import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import type { PageSummary } from './api';
import { nativeInfo, nativeInvoke } from './native';
import { queryClient } from './queries';

// Discord activity ("Reading a PDF" under your name in Discord), in the Windows app only, when the
// server's admin has set a Discord application ID. On unless the person turns it off; page names are
// only shown when they turn that on. Both choices are kept with the account (/api/auth/me/prefs).

/** The server's sign-in options (shared with the sign-in page and Settings under the same key). */
export function useAuthOptions() {
  return useQuery({
    queryKey: ['auth-options'],
    queryFn: () => fetch('/api/auth/options').then((r) => r.json() as Promise<{ emailCodes?: boolean; discordAppId?: string | null }>),
    staleTime: 60_000,
  });
}

const PREFS_KEY = ['account-prefs'];

/** The account's saved preferences (the Discord choices among them). */
export function useAccountPrefs(enabled = true) {
  return useQuery({
    queryKey: PREFS_KEY,
    queryFn: async () => {
      const res = await fetch('/api/auth/me/prefs', { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`Couldn’t load your settings (${res.status})`);
      return ((await res.json()).prefs ?? {}) as Record<string, string>;
    },
    staleTime: 5 * 60_000,
    enabled,
  });
}

/** Saves one preference to the account (null removes it, back to the default). */
export async function setAccountPref(key: string, value: string | null) {
  const before = queryClient.getQueryData<Record<string, string>>(PREFS_KEY);
  const next = { ...(before ?? {}) };
  if (value === null) delete next[key];
  else next[key] = value;
  queryClient.setQueryData(PREFS_KEY, next);
  try {
    const res = await fetch('/api/auth/me/prefs', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefs: { [key]: value } }),
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error(`Couldn’t save the setting (${res.status})`);
    queryClient.setQueryData(PREFS_KEY, ((await res.json()).prefs ?? next) as Record<string, string>);
  } catch (err) {
    queryClient.setQueryData(PREFS_KEY, before);
    throw err;
  }
}

/** Whether Discord activity can be shown here: the Windows app, with an application ID from the server. */
export function useDiscordAvailable(): string | null {
  const options = useAuthOptions();
  const appId = options.data?.discordAppId;
  return nativeInfo()?.platform === 'windows' && appId ? appId : null;
}

interface Activity {
  appId: string;
  details?: string;
  state?: string;
  /** Unix seconds. */
  startedAt?: number;
  largeImage?: string;
  largeText?: string;
}

/** Discord takes about one change every 15 seconds. */
const EVERY = 15_000;

const fileKind = (name: string) =>
  /\.pdf$/i.test(name)
    ? 'Reading a PDF'
    : /\.(docx?|odt|rtf)$/i.test(name)
      ? 'Editing a document'
      : /\.(xlsx?|ods|csv)$/i.test(name)
        ? 'In a spreadsheet'
        : /\.(pptx?|odp)$/i.test(name)
          ? 'In a presentation'
          : /\.(png|jpe?g|gif|webp|svg|bmp|heic|avif)$/i.test(name)
            ? 'Looking at a picture'
            : /\.(mp4|webm|mov|mkv)$/i.test(name)
              ? 'Watching a video'
              : 'Looking at a file';

const pageKind = (type: PageSummary['type']) =>
  type === 'document' ? 'Editing a document' : type === 'board' ? 'On a board' : type === 'calendar' ? 'In a calendar' : type === 'form' ? 'Editing a form' : type === 'chart' ? 'Looking at a chart' : 'In a table';

/** What this person is doing, from where they are in the app: the kind of thing, and its name. */
function describe(path: string, file: { id: string; name: string | null } | null, pages: PageSummary[]): { key: string; kind: string; name?: string } {
  if (file) return { key: `file:${file.id}`, kind: fileKind(file.name ?? ''), name: file.name ?? undefined };
  const m = /^\/w\/[^/]+\/?(.*)$/.exec(path);
  const rest = m?.[1] ?? '';
  const [section, id] = rest.split('/');
  if (section === 'p' && id) {
    const page = pages.find((p) => p.id === id);
    return { key: `page:${id}`, kind: page ? pageKind(page.type) : 'Editing a document', name: page?.title || undefined };
  }
  const simple: Record<string, string> = {
    chat: 'In chat',
    meet: 'In a meeting',
    meetings: 'Looking at meetings',
    whiteboards: id ? 'Drawing on a whiteboard' : 'Looking at whiteboards',
    calendar: 'Planning in the calendar',
    today: 'Planning the day',
    files: 'Looking through files',
    ai: 'Talking with the assistant',
    graph: 'Exploring the graph',
  };
  return { key: `${section}:${section === 'meet' ? '' : (id ?? '')}`, kind: simple[section] ?? 'In the workspace' };
}

const clip = (s: string) => (s.length > 120 ? `${s.slice(0, 119)}…` : s);

/**
 * Follows where the person is in the app and tells Discord (through the Windows app), at most once
 * every 15 seconds, always ending on the latest. Clears it when turned off or on leaving (signing out).
 */
export function DiscordPresence({ pages }: { pages: PageSummary[] }) {
  const appId = useDiscordAvailable();
  const prefs = useAccountPrefs(!!appId);
  const on = !!appId && prefs.isSuccess && prefs.data.discordActivity !== 'off';
  const names = prefs.data?.discordNames === 'on';
  const location = useLocation();
  const [search] = useSearchParams();
  const fileId = search.get('file');
  const what = describe(location.pathname, fileId ? { id: fileId, name: search.get('fname') } : null, pages);
  const name = what.name?.trim() ?? '';

  // When the current thing started (a new page or file starts the clock again).
  const started = useRef<{ key: string; at: number } | null>(null);
  if (!started.current || started.current.key !== what.key) started.current = { key: what.key, at: Math.floor(Date.now() / 1000) };

  const sent = useRef({ at: 0, json: '' });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef<Activity | null>(null);

  const activity: Activity | null = on
    ? {
        appId: appId!,
        details: what.kind,
        // Discord wants at least 2 characters.
        state: names && name.length >= 2 ? clip(name) : undefined,
        startedAt: started.current.at,
        largeImage: 'atrium',
        largeText: 'Atrium',
      }
    : null;
  const json = activity ? JSON.stringify(activity) : '';

  useEffect(() => {
    latest.current = activity;
    const flush = () => {
      timer.current = undefined;
      const a = latest.current;
      const j = a ? JSON.stringify(a) : '';
      if (j === sent.current.json) return;
      sent.current = { at: Date.now(), json: j };
      if (a) void nativeInvoke<boolean>('discord_set_activity', { activity: a }).catch(() => {});
      else void nativeInvoke('discord_clear').catch(() => {});
    };
    if (json === sent.current.json) return;
    // Turning it off is passed on straight away; changes wait their turn.
    const wait = json ? Math.max(0, sent.current.at + EVERY - Date.now()) : 0;
    clearTimeout(timer.current);
    if (wait === 0) flush();
    else timer.current = setTimeout(flush, wait);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [json]);

  // Leaving the app's pages (signing out): nothing to show.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (sent.current.json) void nativeInvoke('discord_clear').catch(() => {});
      sent.current = { at: 0, json: '' };
    },
    [],
  );
  return null;
}
