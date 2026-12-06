import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import type { PageSummary } from './api';
import { nativeInfo, nativeInvoke } from './native';
import { queryClient } from './queries';

// Discord activity ("Reading a PDF" under your name in Discord), in the Windows app only, when the
// server's admin has set a Discord application ID. On unless the person turns it off; page names are
// only shown when they turn that on, and each kind of activity can be worded their own way. These choices are kept with the account (/api/auth/me/prefs).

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

/** Discord accepts 5 changes every 20 seconds: one every 4 seconds stays inside that. */
const EVERY = 4_000;

/** Every kind of activity, with the words Discord shows unless the person wrote their own. */
export const ACTIVITIES = [
  { id: 'pdf', group: 'Files', label: 'Reading a PDF' },
  { id: 'docFile', group: 'Files', label: 'Editing a document' },
  { id: 'sheet', group: 'Files', label: 'In a spreadsheet' },
  { id: 'slides', group: 'Files', label: 'In a presentation' },
  { id: 'picture', group: 'Files', label: 'Looking at a picture' },
  { id: 'video', group: 'Files', label: 'Watching a video' },
  { id: 'file', group: 'Files', label: 'Looking at a file' },
  { id: 'document', group: 'Pages', label: 'Editing a document' },
  { id: 'table', group: 'Pages', label: 'In a table' },
  { id: 'board', group: 'Pages', label: 'On a board' },
  { id: 'calendarPage', group: 'Pages', label: 'In a calendar' },
  { id: 'form', group: 'Pages', label: 'Editing a form' },
  { id: 'chart', group: 'Pages', label: 'Looking at a chart' },
  { id: 'chat', group: 'Elsewhere in the app', label: 'In chat' },
  { id: 'meet', group: 'Elsewhere in the app', label: 'In a meeting' },
  { id: 'meetings', group: 'Elsewhere in the app', label: 'Looking at meetings' },
  { id: 'whiteboard', group: 'Elsewhere in the app', label: 'Drawing on a whiteboard' },
  { id: 'whiteboards', group: 'Elsewhere in the app', label: 'Looking at whiteboards' },
  { id: 'calendar', group: 'Elsewhere in the app', label: 'Planning in the calendar' },
  { id: 'today', group: 'Elsewhere in the app', label: 'Planning the day' },
  { id: 'files', group: 'Elsewhere in the app', label: 'Looking through files' },
  { id: 'ai', group: 'Elsewhere in the app', label: 'Talking with the assistant' },
  { id: 'graph', group: 'Elsewhere in the app', label: 'Exploring the graph' },
  { id: 'workspace', group: 'Elsewhere in the app', label: 'In the workspace' },
] as const;

export type ActivityId = (typeof ACTIVITIES)[number]['id'];

/** The longest wording Discord shows in full. */
export const LABEL_MAX = 100;

/** The person's own wordings (pref `discordLabels`, JSON {id: text}). */
export function customLabels(prefs: Record<string, string> | undefined): Partial<Record<ActivityId, string>> {
  try {
    const v = JSON.parse(prefs?.discordLabels ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Partial<Record<ActivityId, string>>) : {};
  } catch {
    return {};
  }
}

/** Saves one wording ('' or the default puts the default back). */
export function setCustomLabel(prefs: Record<string, string> | undefined, id: ActivityId, text: string) {
  const labels = customLabels(prefs);
  const clean = text.trim().slice(0, LABEL_MAX);
  const fallback = ACTIVITIES.find((a) => a.id === id)!.label;
  if (!clean || clean === fallback) delete labels[id];
  else labels[id] = clean;
  return setAccountPref('discordLabels', Object.keys(labels).length ? JSON.stringify(labels) : null);
}

export const resetCustomLabels = () => setAccountPref('discordLabels', null);

const labelOf = (id: ActivityId, labels: Partial<Record<ActivityId, string>>) => labels[id]?.trim() || ACTIVITIES.find((a) => a.id === id)!.label;

const fileKind = (name: string): ActivityId =>
  /\.pdf$/i.test(name)
    ? 'pdf'
    : /\.(docx?|odt|rtf)$/i.test(name)
      ? 'docFile'
      : /\.(xlsx?|ods|csv)$/i.test(name)
        ? 'sheet'
        : /\.(pptx?|odp)$/i.test(name)
          ? 'slides'
          : /\.(png|jpe?g|gif|webp|svg|bmp|heic|avif)$/i.test(name)
            ? 'picture'
            : /\.(mp4|webm|mov|mkv)$/i.test(name)
              ? 'video'
              : 'file';

const pageKind = (type: PageSummary['type']): ActivityId =>
  type === 'document' ? 'document' : type === 'board' ? 'board' : type === 'calendar' ? 'calendarPage' : type === 'form' ? 'form' : type === 'chart' ? 'chart' : 'table';

const SECTIONS: Record<string, ActivityId> = {
  chat: 'chat',
  meet: 'meet',
  meetings: 'meetings',
  calendar: 'calendar',
  today: 'today',
  files: 'files',
  ai: 'ai',
  graph: 'graph',
};

/** What this person is doing, from where they are in the app: the kind of thing, and its name. */
function describe(path: string, file: { id: string; name: string | null } | null, pages: PageSummary[]): { key: string; kind: ActivityId; name?: string } {
  if (file) return { key: `file:${file.id}`, kind: fileKind(file.name ?? ''), name: file.name ?? undefined };
  const m = /^\/w\/[^/]+\/?(.*)$/.exec(path);
  const rest = m?.[1] ?? '';
  const [section, id] = rest.split('/');
  if (section === 'p' && id) {
    const page = pages.find((p) => p.id === id);
    return { key: `page:${id}`, kind: page ? pageKind(page.type) : 'document', name: page?.title || undefined };
  }
  const kind: ActivityId = section === 'whiteboards' ? (id ? 'whiteboard' : 'whiteboards') : (SECTIONS[section] ?? 'workspace');
  return { key: `${section}:${section === 'meet' ? '' : (id ?? '')}`, kind };
}

const clip = (s: string) => (s.length > 120 ? `${s.slice(0, 119)}…` : s);

/**
 * Follows where the person is in the app and tells Discord (through the Windows app), at most once
 * every 4 seconds, always ending on the latest. Clears it when turned off or on leaving (signing out).
 */
export function DiscordPresence({ pages }: { pages: PageSummary[] }) {
  const appId = useDiscordAvailable();
  const prefs = useAccountPrefs(!!appId);
  const on = !!appId && prefs.isSuccess && prefs.data.discordActivity !== 'off';
  const names = prefs.data?.discordNames === 'on';
  const labels = customLabels(prefs.data);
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
        details: clip(labelOf(what.kind, labels)),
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
