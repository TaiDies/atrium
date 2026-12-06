import { useCallback, useEffect, useRef, useState } from 'react';
import { toastError } from '../components/ui';
import { api } from '../lib/api';

// Rows of a database linked to pages of a PDF. When every row linked to a page is done, the viewer can
// hide that page (nothing is deleted: not the page, not the drawings on it). The links live on the
// server (see server routes /api/files/:id/page-links).

export interface PageLink {
  id: string;
  /** The database page the row is in. */
  pageId: string;
  pageTitle: string;
  rowId: string;
  rowTitle: string;
  /** 1-based PDF page numbers. */
  pages: number[];
  done: boolean;
  /** The row was deleted from its database (the link is kept until removed). */
  missing: boolean;
  /** Whether this person can tick or untick the row (they can edit its table, and it has a tick property). */
  canTick?: boolean;
}

/** A property that can say whether a row is done: a select (or status) or a checkbox. */
export interface TickField {
  id: string;
  name: string;
  type: 'select' | 'checkbox';
  options?: { id: string; name: string; color: string }[];
}

/** Which property, and which of its values, mean ticked and unticked ('' = empty; checkboxes 'true'/'false'). */
export interface TickState {
  fieldId: string;
  doneValue: string;
  undoneValue: string;
}

export interface LinkableRow {
  rowId: string;
  title: string;
  done: boolean;
}

export interface LinkableDatabase {
  pageId: string;
  title: string;
  icon: string;
}

const base = (fileId: string) => `/api/files/${fileId}/page-links`;

export const listDatabases = (fileId: string) => api<{ databases: LinkableDatabase[] }>(`${base(fileId)}/databases`).then((r) => r.databases);

export const listRows = (fileId: string, pageId: string) =>
  api<{ pageTitle: string; rows: LinkableRow[] }>(`${base(fileId)}/rows?pageId=${encodeURIComponent(pageId)}`).then((r) => r.rows);

export const saveLink = (fileId: string, pageId: string, rowId: string, pages: number[]) =>
  api<{ link: PageLink | null }>(base(fileId), { method: 'PUT', body: { pageId, rowId, pages } }).then((r) => r.link);

export const removeLink = (fileId: string, id: string) => api(`${base(fileId)}/${id}`, { method: 'DELETE' });

/** A table's tick properties, the chosen rule (null = automatic) and the automatic guess. */
export const tickFields = (fileId: string, pageId: string) =>
  api<{ fields: TickField[]; state: TickState | null; guess: TickState | null }>(`${base(fileId)}/fields?pageId=${encodeURIComponent(pageId)}`);

export const saveTickState = (fileId: string, pageId: string, state: TickState) =>
  api<{ state: TickState }>(`${base(fileId)}/state`, { method: 'PUT', body: { pageId, ...state } }).then((r) => r.state);

/** Back to the automatic choice. */
export const clearTickState = (fileId: string, pageId: string) => api(`${base(fileId)}/state?pageId=${encodeURIComponent(pageId)}`, { method: 'DELETE' });

export const tickLink = (fileId: string, linkId: string, done: boolean) =>
  api<{ link: PageLink }>(`${base(fileId)}/${linkId}/done`, { method: 'POST', body: { done } }).then((r) => r.link);

/**
 * The file's links, kept fresh: fetched on open, every 20 seconds while the viewer is open and visible,
 * and whenever the window comes back into focus (so marking a row done elsewhere hides its pages soon).
 */
export function usePageLinks(fileId: string | null) {
  const [links, setLinks] = useState<PageLink[]>([]);
  const [loaded, setLoaded] = useState(false);
  // Ticks sent and not answered yet: a refresh that started before them mustn't undo them on screen.
  const pending = useRef(new Map<string, boolean>());
  const refresh = useCallback(async () => {
    if (!fileId) return;
    try {
      const r = await api<{ links: PageLink[] }>(base(fileId));
      const next = r.links.map((l) => (pending.current.has(l.id) ? { ...l, done: pending.current.get(l.id)! } : l));
      setLinks((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      setLoaded(true);
    } catch {
      // Keep what we have (offline, or the server doesn't know links yet).
    }
  }, [fileId]);
  /** Ticks or unticks a linked row: shown straight away, then saved (put back, with a message, if that fails). */
  const setDone = useCallback(
    async (linkId: string, done: boolean) => {
      if (!fileId) return;
      const patch = (d: boolean) => setLinks((prev) => prev.map((l) => (l.id === linkId ? { ...l, done: d } : l)));
      pending.current.set(linkId, done);
      patch(done);
      try {
        await tickLink(fileId, linkId, done);
      } catch (err) {
        patch(!done);
        toastError(err);
      } finally {
        pending.current.delete(linkId);
      }
      // Other links may share the row (or the rule may see it differently): take the server's word.
      void refresh();
    },
    [fileId, refresh],
  );
  useEffect(() => {
    if (!fileId) return;
    void refresh();
    const tick = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const timer = window.setInterval(tick, 20_000);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [fileId, refresh]);
  return { links, loaded, refresh, setDone };
}

/**
 * Pages of a row that becomes done while you're reading inside it don't vanish under you: they stay
 * until you leave the row's pages (past its last page or before its first). Returns the links as they
 * should count for hiding (rows still being read count as not done). Unticking cancels it.
 *
 * Worked out while rendering (not in an effect) so the pages never disappear for a frame first; the
 * bookkeeping only changes when the links or the pages being read change, so rendering twice is harmless.
 */
export function useDeferredDone(links: PageLink[], loaded: boolean, reading: number[]): PageLink[] {
  const known = useRef<Map<string, boolean> | null>(null);
  const seenLinks = useRef<PageLink[] | null>(null);
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  let next: Set<string> | null = null;
  const inside = (l: PageLink) => {
    if (!l.pages.length || !reading.length) return false;
    const first = l.pages[0];
    const last = l.pages[l.pages.length - 1];
    return reading.some((p) => p >= first && p <= last);
  };
  if (loaded && seenLinks.current !== links) {
    const before = known.current;
    for (const l of links) {
      const was = before?.get(l.id);
      const nowDone = l.done && !l.missing;
      // Became done (or was linked already done) while reading inside it: keep its pages for now.
      if (before && nowDone && was !== true && inside(l) && !held.has(l.id)) (next ??= new Set(held)).add(l.id);
      if (!nowDone && held.has(l.id)) (next ??= new Set(held)).delete(l.id);
    }
    for (const id of held) if (!links.some((l) => l.id === id)) (next ??= new Set(held)).delete(id);
    known.current = new Map(links.map((l) => [l.id, l.done && !l.missing]));
    seenLinks.current = links;
  }
  // Left the row's pages: let them go.
  for (const id of next ?? held) {
    const l = links.find((x) => x.id === id);
    if (l && !inside(l)) (next ??= new Set(held)).delete(id);
  }
  if (next && (next.size !== held.size || [...next].some((id) => !held.has(id)))) setHeld(next);
  const effective = next ?? held;
  return useMemoLinks(links, effective);
}

function useMemoLinks(links: PageLink[], held: ReadonlySet<string>): PageLink[] {
  const cache = useRef<{ links: PageLink[]; key: string; out: PageLink[] } | null>(null);
  const key = [...held].sort().join(',');
  if (cache.current && cache.current.links === links && cache.current.key === key) return cache.current.out;
  const out = held.size ? links.map((l) => (held.has(l.id) ? { ...l, done: false } : l)) : links;
  cache.current = { links, key, out };
  return out;
}

/** Pages to hide: those linked to at least one row, where every row linked to them is done. */
export function hiddenPagesOf(links: PageLink[]): Set<number> {
  const state = new Map<number, boolean>();
  for (const l of links) for (const p of l.pages) state.set(p, (state.get(p) ?? true) && l.done && !l.missing);
  const out = new Set<number>();
  for (const [p, done] of state) if (done) out.add(p);
  return out;
}

/** "3, 5-8, 12" → [3, 5, 6, 7, 8, 12] (only pages 1..max); null when it can't be read. */
export function parsePages(text: string, max: number): number[] | null {
  const out = new Set<number>();
  for (const part of text.split(/[,،\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(part);
    if (!m) return null;
    let a = Number(m[1]);
    let b = m[2] ? Number(m[2]) : a;
    if (a > b) [a, b] = [b, a];
    if (a < 1 || b > max || b - a > 2000) return null;
    for (let p = a; p <= b; p++) out.add(p);
  }
  return out.size ? [...out].sort((x, y) => x - y) : null;
}

/** [3, 5, 6, 7, 8, 12] → "3, 5–8, 12". */
export function formatPages(pages: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < pages.length; ) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    parts.push(j > i ? `${pages[i]}–${pages[j]}` : String(pages[i]));
    i = j + 1;
  }
  return parts.join(', ');
}
