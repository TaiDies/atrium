import clsx from 'clsx';
import { Check, CornerDownRight, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toastError } from '../components/ui';
import { formatPages, type LinkableDatabase, type LinkableRow, listDatabases, listRows, type PageLink, parsePages, removeLink, saveLink } from './pageLinks';

// The PDF's link settings: which database rows are linked to which pages, whether pages of finished
// rows are hidden, and linking another row. Hidden pages and the drawings on them are only hidden.

export function PageLinksPanel({
  fileId,
  links,
  total,
  page,
  canEdit,
  hideDone,
  hiddenCount,
  onHideDone,
  onChanged,
  onGo,
}: {
  fileId: string;
  links: PageLink[];
  /** How many pages the PDF has. */
  total: number;
  /** The page being read (the default for a new link). */
  page: number;
  canEdit: boolean;
  hideDone: boolean;
  hiddenCount: number;
  onHideDone: (v: boolean) => void;
  /** After a link was added, changed or removed. */
  onChanged: () => void;
  /** Go to a page. */
  onGo: (page: number) => void;
}) {
  const groups = useMemo(() => {
    const out = new Map<string, { title: string; links: PageLink[] }>();
    for (const l of links) {
      const g = out.get(l.pageId) ?? { title: l.pageTitle || 'Untitled', links: [] };
      g.links.push(l);
      out.set(l.pageId, g);
    }
    return [...out.values()];
  }, [links]);
  const done = links.filter((l) => l.done && !l.missing).length;

  return (
    <div className="w-[min(26rem,calc(100vw-2rem))] space-y-4 p-4 text-sm">
      <div>
        <div className="font-medium">Linked rows</div>
        <p className="text-xs text-muted">
          Link rows of a table to pages of this PDF. When a row is marked done, its pages can be hidden. Nothing is deleted: not the pages, not your drawings.
        </p>
      </div>

      <label className="flex cursor-pointer items-start gap-2">
        <input type="checkbox" checked={hideDone} onChange={(e) => onHideDone(e.target.checked)} className="mt-0.5" />
        <span>
          <span className="block">Hide pages of finished rows</span>
          <span className="block text-xs text-muted">
            {links.length === 0
              ? 'No rows linked yet.'
              : hideDone
                ? `${hiddenCount} ${hiddenCount === 1 ? 'page' : 'pages'} hidden · ${done} of ${links.length} rows done`
                : `Showing every page · ${done} of ${links.length} rows done`}
          </span>
        </span>
      </label>

      {groups.length > 0 && (
        <div className="max-h-72 space-y-3 overflow-y-auto pe-1">
          {groups.map((g) => (
            <div key={g.title} className="space-y-1">
              <div className="truncate text-xs font-medium tracking-wide text-muted uppercase" dir="auto">
                {g.title}
              </div>
              {g.links.map((l) => (
                <LinkRow key={l.id} link={l} fileId={fileId} total={total} canEdit={canEdit} onChanged={onChanged} onGo={onGo} />
              ))}
            </div>
          ))}
        </div>
      )}

      {canEdit && <AddLink fileId={fileId} total={total} page={page} links={links} onChanged={onChanged} />}
    </div>
  );
}

function LinkRow({ link, fileId, total, canEdit, onChanged, onGo }: { link: PageLink; fileId: string; total: number; canEdit: boolean; onChanged: () => void; onGo: (page: number) => void }) {
  const [text, setText] = useState(formatPages(link.pages));
  useEffect(() => setText(formatPages(link.pages)), [link.pages]);
  const parsed = parsePages(text, total);
  const changed = parsed !== null && formatPages(parsed) !== formatPages(link.pages);
  const save = async () => {
    if (!parsed || !changed) return;
    try {
      await saveLink(fileId, link.pageId, link.rowId, parsed);
      onChanged();
    } catch (err) {
      toastError(err);
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-hover">
      <span
        title={link.missing ? 'This row was deleted from its table' : link.done ? 'Done' : 'Not done yet'}
        className={clsx(
          'flex size-4 shrink-0 items-center justify-center rounded-full border',
          link.missing ? 'border-dashed border-line' : link.done ? 'border-accent bg-accent text-white' : 'border-line',
        )}
      >
        {link.done && !link.missing && <Check size={11} strokeWidth={3} />}
      </span>
      <button className={clsx('min-w-0 flex-1 truncate text-start', link.missing && 'text-muted line-through')} dir="auto" title="Go to its first page" onClick={() => link.pages[0] && onGo(link.pages[0])}>
        {link.rowTitle || 'Untitled'}
      </button>
      {canEdit ? (
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => e.key === 'Enter' && void save()}
          aria-label="Pages"
          title="Pages, like 12-15, 18"
          className={clsx('w-24 shrink-0 rounded border bg-bg px-1.5 py-0.5 text-xs tabular-nums', parsed ? 'border-line' : 'border-red-500')}
        />
      ) : (
        <span className="shrink-0 text-xs text-muted tabular-nums">{formatPages(link.pages)}</span>
      )}
      {canEdit && (
        <button
          className="shrink-0 rounded p-1 text-muted hover:bg-active hover:text-fg"
          title="Unlink (the row and the pages stay)"
          aria-label="Unlink"
          onClick={() => void removeLink(fileId, link.id).then(onChanged, toastError)}
        >
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}

function AddLink({ fileId, total, page, links, onChanged }: { fileId: string; total: number; page: number; links: PageLink[]; onChanged: () => void }) {
  const [databases, setDatabases] = useState<LinkableDatabase[] | null>(null);
  const [db, setDb] = useState(() => links[links.length - 1]?.pageId ?? '');
  const [rows, setRows] = useState<LinkableRow[]>([]);
  const [row, setRow] = useState('');
  const [text, setText] = useState(String(page));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    listDatabases(fileId).then(setDatabases, () => setDatabases([]));
  }, [fileId]);
  useEffect(() => {
    setRows([]);
    setRow('');
    if (db) listRows(fileId, db).then(setRows, toastError);
  }, [fileId, db]);
  const linked = useMemo(() => new Set(links.filter((l) => l.pageId === db).map((l) => l.rowId)), [links, db]);
  const parsed = parsePages(text, total);
  const add = async () => {
    if (!db || !row || !parsed) return;
    setBusy(true);
    try {
      const existing = links.find((l) => l.pageId === db && l.rowId === row);
      // Linking a row that's already linked adds these pages to it.
      const pages = existing ? [...new Set([...existing.pages, ...parsed])].sort((a, b) => a - b) : parsed;
      await saveLink(fileId, db, row, pages);
      onChanged();
      // Ready for the next row of the same table.
      const at = rows.findIndex((r) => r.rowId === row);
      setRow(rows[at + 1]?.rowId ?? '');
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <div className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted uppercase">
        <CornerDownRight size={13} /> Link a row
      </div>
      <select value={db} onChange={(e) => setDb(e.target.value)} className="w-full rounded-lg border border-line bg-bg px-2 py-1.5" dir="auto">
        <option value="">{databases === null ? 'Loading tables…' : databases.length ? 'Choose a table…' : 'No tables in this workspace'}</option>
        {databases?.map((d) => (
          <option key={d.pageId} value={d.pageId}>
            {d.icon ? `${d.icon} ` : ''}
            {d.title || 'Untitled'}
          </option>
        ))}
      </select>
      <select value={row} onChange={(e) => setRow(e.target.value)} disabled={!db} className="w-full rounded-lg border border-line bg-bg px-2 py-1.5 disabled:opacity-50" dir="auto">
        <option value="">{db ? 'Choose a row…' : 'Choose a table first'}</option>
        {rows.map((r) => (
          <option key={r.rowId} value={r.rowId}>
            {linked.has(r.rowId) ? '🔗 ' : ''}
            {r.done ? '✓ ' : ''}
            {r.title || 'Untitled'}
          </option>
        ))}
      </select>
      <div className="flex items-center gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void add()}
          placeholder="Pages, like 12-15, 18"
          aria-label="Pages"
          className={clsx('min-w-0 flex-1 rounded-lg border bg-bg px-2 py-1.5 tabular-nums', parsed || !text ? 'border-line' : 'border-red-500')}
        />
        <button onClick={() => void add()} disabled={!db || !row || !parsed || busy} className="rounded-lg bg-accent px-3 py-1.5 text-white disabled:opacity-50">
          Link
        </button>
      </div>
    </div>
  );
}
