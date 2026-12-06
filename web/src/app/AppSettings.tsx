import { toastError } from '../components/ui';
import { setAccountPref, useAccountPrefs, useDiscordAvailable } from '../lib/discord';
import { canCheckUpdates, UpdatesSection } from './AppUpdate';
import { Row, Switch } from './NotificationSettings';

// Settings → App (only in the Windows and Android apps): updates, and (Windows) Discord activity.

/** Whether the App tab has anything to show here. */
export const hasAppSettings = () => canCheckUpdates();

export function AppTab() {
  const discord = useDiscordAvailable();
  return (
    <div className="space-y-8">
      {canCheckUpdates() && (
        <section>
          <h3 className="text-base font-semibold">Updates</h3>
          <p className="mt-1 text-sm text-muted">New versions are installed only when you say so.</p>
          <div className="mt-3 rounded-xl border border-line px-4">
            <UpdatesSection />
          </div>
        </section>
      )}
      {discord && <DiscordSection />}
    </div>
  );
}

function DiscordSection() {
  const prefs = useAccountPrefs();
  const on = prefs.data?.discordActivity !== 'off';
  const names = prefs.data?.discordNames === 'on';
  const set = (key: string, value: string | null) => void setAccountPref(key, value).catch(toastError);
  return (
    <section>
      <h3 className="text-base font-semibold">Discord</h3>
      <p className="mt-1 text-sm text-muted">While Discord is open on this computer, your Discord profile can show what you’re doing in Atrium.</p>
      <div className="mt-3 divide-y divide-line rounded-xl border border-line px-4">
        <Row title="Show what I’m doing on Discord" hint="Like “Reading a PDF”, “Editing a document” or “In a meeting”.">
          <Switch on={on} disabled={!prefs.isSuccess} onChange={(v) => set('discordActivity', v ? null : 'off')} />
        </Row>
        <Row title="Show page names" hint="Also show the name of the page or file you have open. Off: only the kind of thing.">
          <Switch on={names} disabled={!prefs.isSuccess || !on} onChange={(v) => set('discordNames', v ? 'on' : null)} />
        </Row>
      </div>
    </section>
  );
}
