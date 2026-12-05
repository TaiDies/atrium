import { useCallback, useEffect, useState } from 'react';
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

/**
 * The file's links, kept fresh: fetched on open, every 20 seconds while the viewer is open and visible,
 * and whenever the window comes back into focus (so marking a row done elsewhere hides its pages soon).
 */
export function usePageLinks(fileId: string | null) {
  const [links, setLinks] = useState<PageLink[]>([]);
  const refresh = useCallback(async () => {
    if (!fileId) return;
    try {
      const r = await api<{ links: PageLink[] }>(base(fileId));
      setLinks((prev) => (JSON.stringify(prev) === JSON.stringify(r.links) ? prev : r.links));
    } catch {
      // Keep what we have (offline, or the server doesn't know links yet).
    }
  }, [fileId]);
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
  return { links, refresh };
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
