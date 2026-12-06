import clsx from 'clsx';
import { Check, ChevronsRight, CornerDownRight, Settings2, Trash2 } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Spinner, toastError } from '../components/ui';
import {
  clearTickState,
  formatPages,
  type LinkableDatabase,
  type LinkableRow,
  listDatabases,
  listRows,
  type PageLink,
  parsePages,
  removeLink,
  saveLink,
  type TickField,
  tickFields,
  type TickState,
  saveTickState,
} from './pageLinks';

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
  onTick,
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
  /** Tick or untick a row. */
  onTick: (link: PageLink, done: boolean) => void;
}) {
  const groups = useMemo(() => {
    const out = new Map<string, { pageId: string; title: string; links: PageLink[] }>();
    for (const l of links) {
      const g = out.get(l.pageId) ?? { pageId: l.pageId, title: l.pageTitle || 'Untitled', links: [] };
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
            <LinkGroup key={g.pageId} fileId={fileId} pageId={g.pageId} title={g.title} canEdit={canEdit} onChanged={onChanged}>
              {g.links.map((l) => (
                <LinkRow key={l.id} link={l} fileId={fileId} total={total} canEdit={canEdit} onChanged={onChanged} onGo={onGo} onTick={onTick} />
              ))}
            </LinkGroup>
          ))}
        </div>
      )}

      {canEdit && <AddLink fileId={fileId} total={total} page={page} links={links} onChanged={onChanged} />}
    </div>
  );
}

/**
 * A linked row's tick: a button that marks the row done or not done when the person may (`link.canTick`),
 * else just shows whether it's done.
 */
export function TickButton({ link, onTick, size = 'sm' }: { link: PageLink; onTick: (link: PageLink, done: boolean) => void; size?: 'sm' | 'md' }) {
  const done = link.done && !link.missing;
  const cls = clsx(
    'flex shrink-0 items-center justify-center rounded-full border transition-colors',
    size === 'md' ? 'size-5' : 'size-4',
    link.missing ? 'border-dashed border-line' : done ? 'border-accent bg-accent text-white' : link.canTick ? 'border-faint' : 'border-line',
  );
  const mark = done && <Check size={size === 'md' ? 13 : 11} strokeWidth={3} />;
  if (!link.canTick || link.missing) {
    return (
      <span title={link.missing ? 'This row was deleted from its table' : done ? 'Done' : 'Not done yet'} className={cls}>
        {mark}
      </span>
    );
  }
  return (
    // A bigger area to tap than the circle itself.
    <button
      role="checkbox"
      aria-checked={done}
      aria-label={done ? `Mark “${link.rowTitle || 'Untitled'}” not done` : `Mark “${link.rowTitle || 'Untitled'}” done`}
      title={done ? 'Done — click to mark not done' : 'Not done — click to mark done'}
      onClick={(e) => {
        e.stopPropagation();
        onTick(link, !done);
      }}
      className="-m-1 shrink-0 rounded-full p-1 hover:bg-active"
    >
      <span className={clsx(cls, !done && 'hover:border-accent')}>{mark}</span>
    </button>
  );
}

/** A table's links, with (for people who can edit the file) what ticking means for that table. */
function LinkGroup({ fileId, pageId, title, canEdit, onChanged, children }: { fileId: string; pageId: string; title: string; canEdit: boolean; onChanged: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1 truncate text-xs font-medium tracking-wide text-muted uppercase" dir="auto">
          {title}
        </div>
        {canEdit && (
          <button
            className={clsx('shrink-0 rounded p-1 text-muted hover:bg-active hover:text-fg', open && 'bg-active text-fg')}
            title="What the tick means"
            aria-label="What the tick means"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <Settings2 size={13} />
          </button>
        )}
      </div>
      {open && <TickSettings fileId={fileId} pageId={pageId} onChanged={onChanged} />}
      {children}
    </div>
  );
}

const describe = (fields: TickField[], s: TickState | null) => {
  if (!s) return null;
  const f = fields.find((x) => x.id === s.fieldId);
  if (!f) return null;
  if (f.type === 'checkbox') return `${f.name || 'Checkbox'} ticked`;
  const name = (id: string) => f.options?.find((o) => o.id === id)?.name ?? '?';
  return `${f.name || 'Select'} → ${name(s.doneValue)}`;
};

/**
 * Which property says a row is done, and (for a select) which option means ticked and which unticked.
 * Automatic until chosen; changes are saved straight away.
 */
function TickSettings({ fileId, pageId, onChanged }: { fileId: string; pageId: string; onChanged: () => void }) {
  const [data, setData] = useState<{ fields: TickField[]; state: TickState | null; guess: TickState | null } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    tickFields(fileId, pageId).then(
      (d) => alive && setData(d),
      (err) => {
        if (alive) setData({ fields: [], state: null, guess: null });
        toastError(err);
      },
    );
    return () => {
      alive = false;
    };
  }, [fileId, pageId]);
  if (!data) return <div className="flex justify-center rounded-lg bg-hover py-3"><Spinner /></div>;
  const { fields, state, guess } = data;
  const auto = describe(fields, guess);
  const current = state ?? guess;
  const field = current ? fields.find((f) => f.id === current.fieldId) : undefined;

  const save = async (next: TickState | null) => {
    setBusy(true);
    try {
      if (next) {
        const saved = await saveTickState(fileId, pageId, next);
        setData((d) => d && { ...d, state: saved });
      } else {
        await clearTickState(fileId, pageId);
        setData((d) => d && { ...d, state: null });
      }
      onChanged();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  const pickField = (id: string) => {
    if (!id) return void save(null);
    const f = fields.find((x) => x.id === id);
    if (!f) return;
    if (f.type === 'checkbox') return void save({ fieldId: f.id, doneValue: 'true', undoneValue: 'false' });
    // The guess's options when it's the same property, else an option that sounds done (or the first).
    const fromGuess = guess?.fieldId === f.id ? guess : null;
    const options = f.options ?? [];
    const done = fromGuess?.doneValue ?? options.find((o) => /done|complete|finish|منته|تم|مكتمل/i.test(o.name))?.id ?? options[0]?.id;
    if (!done) return void save({ fieldId: f.id, doneValue: '', undoneValue: '' });
    void save({ fieldId: f.id, doneValue: done, undoneValue: fromGuess?.undoneValue ?? '' });
  };
  const select = 'w-full min-w-0 rounded-lg border border-line bg-bg px-2 py-1 text-sm disabled:opacity-50';

  return (
    <div className="space-y-2 rounded-lg bg-hover p-2.5 text-xs">
      <div className="font-medium text-fg">What the tick means</div>
      {fields.length === 0 ? (
        <p className="text-muted">This table has no select or checkbox property. Add one (like Status) to tick rows from here.</p>
      ) : (
        <>
          <label className="block space-y-1">
            <span className="text-muted">Property</span>
            <select value={state?.fieldId ?? ''} onChange={(e) => pickField(e.target.value)} disabled={busy} className={select} dir="auto">
              <option value="">{auto ? `Automatic: ${auto}` : 'Automatic (none found)'}</option>
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name || 'Untitled'} ({f.type === 'checkbox' ? 'checkbox' : 'select'})
                </option>
              ))}
            </select>
          </label>
          {state && field?.type === 'select' && (
            <div className="grid grid-cols-2 gap-2">
              <label className="block min-w-0 space-y-1">
                <span className="text-muted">Checked</span>
                <select value={state.doneValue} onChange={(e) => void save({ ...state, doneValue: e.target.value })} disabled={busy} className={select} dir="auto">
                  {!state.doneValue && <option value="">Choose…</option>}
                  {field.options?.map((o) => (
                    <option key={o.id} value={o.id} disabled={o.id === state.undoneValue}>
                      {o.name || 'Untitled'}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block min-w-0 space-y-1">
                <span className="text-muted">Unchecked</span>
                <select value={state.undoneValue} onChange={(e) => void save({ ...state, undoneValue: e.target.value })} disabled={busy} className={select} dir="auto">
                  <option value="">Empty</option>
                  {field.options?.map((o) => (
                    <option key={o.id} value={o.id} disabled={o.id === state.doneValue}>
                      {o.name || 'Untitled'}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <p className="text-muted">
            {state
              ? 'Rows count as done when this property has the checked value. '
              : 'Chosen for you from the table’s properties. Pick one to choose yourself. '}
            {state && (
              <button className="text-accent hover:underline" disabled={busy} onClick={() => void save(null)}>
                Back to automatic
              </button>
            )}
          </p>
        </>
      )}
    </div>
  );
}

function LinkRow({
  link,
  fileId,
  total,
  canEdit,
  onChanged,
  onGo,
  onTick,
}: {
  link: PageLink;
  fileId: string;
  total: number;
  canEdit: boolean;
  onChanged: () => void;
  onGo: (page: number) => void;
  onTick: (link: PageLink, done: boolean) => void;
}) {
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
      <TickButton link={link} onTick={onTick} />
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

/**
 * On the PDF, at the side: the linked rows the page being read belongs to, each with its tick, so a row
 * can be marked done (or not) without opening the panel. Folds into a small chip. Nothing when the page
 * isn't linked to any row.
 */
export function ReadingRows({
  links,
  reading,
  collapsed,
  onCollapse,
  onTick,
}: {
  links: PageLink[];
  /** The page(s) on screen: one in the scrolling view, the open pair in the book view. */
  reading: number[];
  collapsed: boolean;
  onCollapse: (collapsed: boolean) => void;
  onTick: (link: PageLink, done: boolean) => void;
}) {
  const here = useMemo(() => links.filter((l) => !l.missing && l.pages.some((p) => reading.includes(p))), [links, reading]);
  if (!here.length) return null;
  const done = here.filter((l) => l.done).length;
  const box = 'pointer-events-auto absolute end-2 top-2 z-10 rounded-xl border border-line bg-surface/95 text-sm shadow-pop backdrop-blur sm:end-6 sm:top-3';
  if (collapsed) {
    return (
      <button
        className={clsx(box, 'flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs text-muted hover:text-fg')}
        onClick={() => onCollapse(false)}
        title="Show the rows this page belongs to"
        aria-label={`This page belongs to ${here.length} linked ${here.length === 1 ? 'row' : 'rows'}; show them`}
      >
        <span className={clsx('flex size-3.5 items-center justify-center rounded-full border', done === here.length ? 'border-accent bg-accent text-white' : 'border-faint')}>
          {done === here.length && <Check size={9} strokeWidth={3} />}
        </span>
        <span className="tabular-nums">
          {done}/{here.length}
        </span>
      </button>
    );
  }
  return (
    <div className={clsx(box, 'flex max-h-[calc(100%-6rem)] w-[min(15rem,calc(100%-1rem))] flex-col overflow-hidden max-sm:w-[min(12.5rem,calc(100%-1rem))]')}>
      <div className="flex shrink-0 items-center gap-1 border-b border-line py-1 ps-3 pe-1">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted">{here.length === 1 ? 'This page’s row' : `This page’s rows · ${done}/${here.length}`}</span>
        <button className="shrink-0 rounded p-1 text-muted hover:bg-hover hover:text-fg" title="Fold" aria-label="Fold the rows into a chip" onClick={() => onCollapse(true)}>
          <ChevronsRight size={14} className="rtl:rotate-180" />
        </button>
      </div>
      <div className="min-h-0 space-y-0.5 overflow-y-auto p-1.5">
        {here.map((l) => (
          <div key={l.id} className="flex items-start gap-2 rounded-lg px-1.5 py-1">
            <span className="mt-0.5">
              <TickButton link={l} onTick={onTick} size="md" />
            </span>
            <div className="min-w-0 flex-1">
              <div className={clsx('line-clamp-2 text-sm leading-snug break-words', l.done && 'text-muted line-through')} dir="auto">
                {l.rowTitle || 'Untitled'}
              </div>
              <div className="truncate text-[11px] text-muted" dir="auto">
                {l.pageTitle || 'Untitled'} · <span className="tabular-nums">{l.pages.length === 1 ? 'p.' : 'pp.'} {formatPages(l.pages)}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
