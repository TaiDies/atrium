//! Discord Rich Presence for the Windows app: shows what the person is doing in Atrium on their
//! Discord profile, when they turned it on in the web app.
//!
//! The web app calls `discord_set_activity` and `discord_clear`. On Windows they talk to the Discord
//! app on the same computer through its local pipe (`\\.\pipe\discord-ipc-0` to `-9`); everywhere
//! else they do nothing, so the web app can call them on every platform.
//!
//! All talking to Discord happens on one thread of its own. A command waits for it for a few seconds
//! at most, so a Discord that doesn't answer never holds up the app.

use serde::Deserialize;

/// What the web app wants shown. Times are in seconds since 1970.
#[derive(Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Activity {
    app_id: String,
    details: Option<String>,
    state: Option<String>,
    started_at: Option<i64>,
    large_image: Option<String>,
    large_text: Option<String>,
}

/// Shows the activity on the person's Discord profile. True when Discord got it, false when Discord
/// isn't running or can't be reached (that is never an error).
#[tauri::command]
pub async fn discord_set_activity(activity: Activity) -> bool {
    #[cfg(windows)]
    {
        windows::ask(windows::Job::Set(activity)).await
    }
    #[cfg(not(windows))]
    {
        let _ = activity;
        false
    }
}

/// Takes the activity off the person's Discord profile and closes the connection.
#[tauri::command]
pub async fn discord_clear() -> Option<()> {
    #[cfg(windows)]
    windows::ask(windows::Job::Clear).await;
    None
}

/// Clears the activity when the app closes (waits a moment at most).
pub fn clear_on_exit() {
    #[cfg(windows)]
    windows::ask_blocking(windows::Job::Clear, std::time::Duration::from_millis(800));
}

/// Cuts a text to Discord's limits: 2 to `max` characters. A single character gets an invisible
/// one added; an empty text is left out.
#[cfg_attr(not(windows), allow(dead_code))]
fn fit(text: Option<&str>, max: usize) -> Option<String> {
    let text = text?.trim();
    match text.chars().count() {
        0 => None,
        1 => Some(format!("{text}\u{200B}")),
        n if n > max => Some(text.chars().take(max - 1).collect::<String>() + "…"),
        _ => Some(text.to_string()),
    }
}

#[cfg(windows)]
mod windows {
    use super::{fit, Activity};
    use serde_json::{json, Value};
    use std::{
        fs::File,
        io::{Read, Write},
        sync::{mpsc, Mutex, OnceLock},
        time::Duration,
    };

    pub enum Job {
        Set(Activity),
        Clear,
    }

    type Sender = mpsc::Sender<(Job, mpsc::Sender<bool>)>;

    /// The thread that talks to Discord, started the first time it's needed.
    fn worker() -> &'static Mutex<Sender> {
        static WORKER: OnceLock<Mutex<Sender>> = OnceLock::new();
        WORKER.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<(Job, mpsc::Sender<bool>)>();
            let _ = std::thread::Builder::new().name("discord".into()).spawn(move || {
                let mut conn: Option<Conn> = None;
                for (job, reply) in rx {
                    let ok = match job {
                        Job::Set(activity) => set(&mut conn, &activity),
                        Job::Clear => {
                            if let Some(mut c) = conn.take() {
                                let _ = c.send_activity(Value::Null);
                            }
                            true
                        }
                    };
                    let _ = reply.send(ok);
                }
            });
            Mutex::new(tx)
        })
    }

    /// Hands the job to the Discord thread and waits for its answer (false if none comes in time).
    pub fn ask_blocking(job: Job, wait: Duration) -> bool {
        let (reply_tx, reply_rx) = mpsc::channel();
        let sent = worker().lock().map(|w| w.send((job, reply_tx)).is_ok()).unwrap_or(false);
        sent && reply_rx.recv_timeout(wait).unwrap_or(false)
    }

    /// The same, from a command: the waiting happens off the app's own threads.
    pub async fn ask(job: Job) -> bool {
        tauri::async_runtime::spawn_blocking(move || ask_blocking(job, Duration::from_secs(4))).await.unwrap_or(false)
    }

    /// Shows the activity, connecting first when there's no connection yet, the app id changed or
    /// Discord was restarted (the old pipe broke).
    fn set(conn: &mut Option<Conn>, activity: &Activity) -> bool {
        if activity.app_id.trim().is_empty() {
            return false;
        }
        if conn.as_ref().is_some_and(|c| c.app_id != activity.app_id) {
            if let Some(mut old) = conn.take() {
                let _ = old.send_activity(Value::Null);
            }
        }
        let body = to_discord(activity);
        // A connection that worked before may have broken since; then connect again once.
        for _ in 0..2 {
            if conn.is_none() {
                *conn = Conn::open(&activity.app_id);
            }
            let Some(c) = conn.as_mut() else { return false };
            if c.send_activity(body.clone()) {
                return true;
            }
            *conn = None;
        }
        false
    }

    /// The activity the way Discord wants it.
    fn to_discord(a: &Activity) -> Value {
        let mut out = serde_json::Map::new();
        if let Some(d) = fit(a.details.as_deref(), 128) {
            out.insert("details".into(), d.into());
        }
        if let Some(s) = fit(a.state.as_deref(), 128) {
            out.insert("state".into(), s.into());
        }
        if let Some(t) = a.started_at.filter(|t| *t > 0) {
            out.insert("timestamps".into(), json!({ "start": t }));
        }
        let mut assets = serde_json::Map::new();
        // An image is a name from the Discord app's art assets or a link; a cut one would be wrong.
        if let Some(img) = a.large_image.as_deref().map(str::trim).filter(|i| !i.is_empty() && i.len() <= 256) {
            assets.insert("large_image".into(), img.into());
        }
        if let Some(t) = fit(a.large_text.as_deref(), 128) {
            assets.insert("large_text".into(), t.into());
        }
        if !assets.is_empty() {
            out.insert("assets".into(), assets.into());
        }
        Value::Object(out)
    }

    /// A connection to the Discord app on this computer.
    struct Conn {
        pipe: File,
        app_id: String,
        nonce: u64,
    }

    impl Conn {
        /// Finds Discord's pipe and introduces the app. None when Discord isn't running.
        fn open(app_id: &str) -> Option<Conn> {
            for i in 0..10 {
                let path = format!(r"\\.\pipe\discord-ipc-{i}");
                let Ok(pipe) = std::fs::OpenOptions::new().read(true).write(true).open(&path) else { continue };
                let mut conn = Conn { pipe, app_id: app_id.to_string(), nonce: 0 };
                if conn.write(0, &json!({ "v": 1, "client_id": app_id })) {
                    // Discord answers with READY, or closes the connection when the app id is wrong.
                    if let Some((1, _)) = conn.read_reply(None) {
                        return Some(conn);
                    }
                }
            }
            None
        }

        /// Sends SET_ACTIVITY (null takes the activity away). False when the pipe broke.
        fn send_activity(&mut self, activity: Value) -> bool {
            self.nonce += 1;
            let nonce = self.nonce.to_string();
            let msg = json!({
                "cmd": "SET_ACTIVITY",
                "args": { "pid": std::process::id(), "activity": activity },
                "nonce": nonce,
            });
            self.write(1, &msg) && self.read_reply(Some(&nonce)).is_some_and(|(op, _)| op == 1)
        }

        /// One message: its kind (opcode) and length, both 4 bytes little-endian, then the JSON.
        fn write(&mut self, opcode: u32, body: &Value) -> bool {
            let json = serde_json::to_vec(body).unwrap_or_default();
            let mut frame = Vec::with_capacity(8 + json.len());
            frame.extend_from_slice(&opcode.to_le_bytes());
            frame.extend_from_slice(&(json.len() as u32).to_le_bytes());
            frame.extend_from_slice(&json);
            self.pipe.write_all(&frame).is_ok() && self.pipe.flush().is_ok()
        }

        fn read(&mut self) -> Option<(u32, Value)> {
            let mut head = [0u8; 8];
            self.pipe.read_exact(&mut head).ok()?;
            let opcode = u32::from_le_bytes(head[0..4].try_into().ok()?);
            let len = u32::from_le_bytes(head[4..8].try_into().ok()?) as usize;
            if len > 1 << 20 {
                return None;
            }
            let mut body = vec![0u8; len];
            self.pipe.read_exact(&mut body).ok()?;
            Some((opcode, serde_json::from_slice(&body).unwrap_or(Value::Null)))
        }

        /// Reads until the answer arrives (the one with this nonce, if given), answering pings on the
        /// way. None when Discord closed the connection.
        fn read_reply(&mut self, nonce: Option<&str>) -> Option<(u32, Value)> {
            for _ in 0..8 {
                let (op, body) = self.read()?;
                match op {
                    // Close.
                    2 => return None,
                    // Ping: answer with pong.
                    3 => {
                        if !self.write(4, &body) {
                            return None;
                        }
                    }
                    1 if nonce.is_none() || body.get("nonce").and_then(Value::as_str) == nonce => return Some((op, body)),
                    _ => {}
                }
            }
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fit;

    #[test]
    fn fits_texts_to_discords_limits() {
        assert_eq!(fit(None, 128), None);
        assert_eq!(fit(Some("  "), 128), None);
        assert_eq!(fit(Some("a"), 128).unwrap().chars().count(), 2);
        assert_eq!(fit(Some("ab"), 128).as_deref(), Some("ab"));
        let long = "é".repeat(300);
        assert_eq!(fit(Some(&long), 128).unwrap().chars().count(), 128);
    }
}
