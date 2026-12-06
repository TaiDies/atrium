import type { FastifyInstance } from 'fastify';
import * as Y from 'yjs';
import { z } from 'zod';
import { type Access, accessMap, atLeast, requireMember, requireUnlocked } from '../access.js';
import { requireUser } from '../auth.js';
import { readDoc } from '../blocks.js';
import { DATABASE_TYPES } from '../collab.js';
import { one, query } from '../db.js';
import { type FieldInfo, fieldsOf, isDoneOption } from '../docIndex.js';
import { updateRowCells } from './rows.js';
import { HttpError, idParams, parse } from '../util.js';

/*
 * Links from pages of a PDF file to cards of a database ("pages 12-14 belong to this card"), so the PDF
 * viewer can hide the pages of cards that are done, and tick cards from the PDF (which changes the card in
 * its database). Per file and database, a chosen property and values can say what done means.
 * The PDF and its drawings never change.
 */

const isDatabase = (type: string) => (DATABASE_TYPES as readonly string[]).includes(type);

interface RowInfo {
  rowId: string;
  title: string;
  done: boolean;
  position: number;
}

/** Which property, and which of its values, mean a card is done ("checked") or not ("unchecked"). */
export interface TickState {
  fieldId: string;
  doneValue: string;
  undoneValue: string;
}

export interface TickField {
  id: string;
  name: string;
  type: 'select' | 'checkbox';
  options?: { id: string; name: string; color: string }[];
}

const isSelectLike = (f: FieldInfo) => f.type === 'select' || f.type === 'status';
const isTickable = (f: FieldInfo) => isSelectLike(f) || f.type === 'checkbox';
const NOT_STARTED = /not started|not done|to ?do|backlog|pending|planned|open|new|unread|pendiente|à faire/i;

/** The properties that can say whether a card is done: single selects (and statuses) and checkboxes. */
export function tickFields(fields: FieldInfo[]): TickField[] {
  return fields.filter(isTickable).map((f) =>
    isSelectLike(f)
      ? { id: f.id, name: f.name, type: 'select' as const, options: (f.options ?? []).map((o) => ({ id: o.id, name: o.name, color: o.color ?? '' })) }
      : { id: f.id, name: f.name, type: 'checkbox' as const },
  );
}

/**
 * The automatic choice: a status property, else a select with an option meaning done (a "Status" column
 * named in another language, beside other selects), else the first checkbox. Done is the first done
 * option; not done is a to-do option ("Not started", "To do"…) when there is one, else empty.
 */
const STATUS_NAME = /^(status|state|progress|الحالة|حالة)$/i;
const hasDone = (f: FieldInfo) => (f.options ?? []).some((o) => isDoneOption(f, o));

export function guessTick(fields: FieldInfo[]): TickState | null {
  const select =
    fields.find((f) => isSelectLike(f) && f.status && hasDone(f)) ??
    // A select called "Status" before other selects that happen to have a "Done" option (a "Type" column, say).
    fields.find((f) => isSelectLike(f) && STATUS_NAME.test(f.name.trim()) && hasDone(f)) ??
    fields.find((f) => isSelectLike(f) && hasDone(f));
  if (select) {
    const options = select.options ?? [];
    const done = options.find((o) => isDoneOption(select, o))!;
    const notDone = options.filter((o) => !isDoneOption(select, o));
    const undone = (select.status ? notDone.find((o) => o.group === 'todo') : undefined) ?? notDone.find((o) => NOT_STARTED.test(o.name));
    return { fieldId: select.id, doneValue: done.id, undoneValue: undone?.id ?? '' };
  }
  const checkbox = fields.find((f) => f.type === 'checkbox');
  return checkbox ? { fieldId: checkbox.id, doneValue: 'true', undoneValue: 'false' } : null;
}

/** The rule in use: the chosen one while its property still exists, else the guess. */
export function tickRule(fields: FieldInfo[], state: TickState | null): (TickState & { field: FieldInfo }) | null {
  const chosen = state ? fields.find((f) => f.id === state.fieldId && isTickable(f)) : undefined;
  if (chosen && state) {
    return chosen.type === 'checkbox' ? { fieldId: chosen.id, doneValue: 'true', undoneValue: 'false', field: chosen } : { ...state, field: chosen };
  }
  const guess = guessTick(fields);
  const field = guess && fields.find((f) => f.id === guess.fieldId);
  return guess && field ? { ...guess, field } : null;
}

/** Whether a card's cells say it's done under a rule. */
export function isTicked(rule: TickState & { field: FieldInfo }, cells: Record<string, unknown>): boolean {
  const v = cells[rule.fieldId];
  return rule.field.type === 'checkbox' ? v === true : typeof v === 'string' && v !== '' && v === rule.doneValue;
}

/** The stored value that ticks (or unticks) a card under a rule: null clears the cell. */
export function tickValue(rule: TickState & { field: FieldInfo }, done: boolean): unknown {
  if (rule.field.type === 'checkbox') return done;
  const v = done ? rule.doneValue : rule.undoneValue;
  return v === '' ? null : v;
}

/** The cards of a database document, in database order, with their title and whether they're done. */
export function rowsOfDatabase(doc: Y.Doc, state: TickState | null = null): RowInfo[] {
  const fields = fieldsOf(doc);
  // Title: the main property, then other text properties, taking the first one the card has filled in
  // (an imported table can end up with an empty main property beside the one that holds the names).
  const titleFields: FieldInfo[] = [...fields.filter((f) => f.primary), ...fields.filter((f) => !f.primary && f.type === 'text')];
  const rule = tickRule(fields, state);
  const out: RowInfo[] = [];
  doc
    .getArray<Y.Map<unknown>>('rows')
    .toArray()
    .forEach((r) => {
      if (!(r instanceof Y.Map)) return;
      const cellsMap = r.get('cells');
      const cells = cellsMap instanceof Y.Map ? (cellsMap.toJSON() as Record<string, unknown>) : {};
      let title = '';
      for (const f of titleFields) {
        const raw = cells[f.id];
        title = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : '';
        if (title) break;
      }
      out.push({ rowId: String(r.get('id')), title, done: rule ? isTicked(rule, cells) : false, position: out.length });
    });
  return out;
}

interface FileRow {
  id: string;
  workspace_id: string;
}

/**
 * The file, readable by this person: members may (like downloading it); a guest only when it's used
 * on a page shared with them. With `write`, a guest also needs edit access to one of those pages (the
 * same rule as drawing on the file in the viewer).
 */
async function requireFile(userId: string, fileId: string, write: boolean): Promise<FileRow & { access: Map<string, Access> }> {
  const file = await one<FileRow>('select id, workspace_id from files where id = $1', [fileId]);
  if (!file) throw new HttpError(404, 'File not found');
  const role = await requireMember(userId, file.workspace_id, undefined, true);
  const access = await accessMap(userId, file.workspace_id);
  if (role === 'guest') {
    const refs = await query<{ page_id: string }>('select page_id from file_refs where file_id = $1', [fileId]);
    const levels = refs.map((r) => access.get(r.page_id) ?? 'none');
    if (!levels.some((l) => l !== 'none')) throw new HttpError(404, 'File not found');
    if (write && !levels.some((l) => atLeast(l, 'edit'))) throw new HttpError(403, "You can't change this file: it's on pages you can only view");
  }
  return { ...file, access };
}

interface DbPage {
  id: string;
  title: string;
  icon: string;
}

/** A database page in the file's workspace that this person can open. */
async function requireDatabase(file: FileRow & { access: Map<string, Access> }, pageId: string): Promise<DbPage> {
  const page = await one<DbPage & { type: string }>(
    'select id, title, icon, type from pages where id = $1 and workspace_id = $2 and deleted_at is null',
    [pageId, file.workspace_id],
  );
  if (!page || (file.access.get(page.id) ?? 'none') === 'none') throw new HttpError(404, 'Database not found');
  if (!isDatabase(page.type)) throw new HttpError(400, 'That page is not a database');
  return page;
}

interface LinkRow {
  id: string;
  page_id: string;
  row_id: string;
  pages: number[];
}

/** One database as the viewer sees it: its cards, and whether this person can tick them. */
interface DbRows {
  rows: Map<string, RowInfo>;
  canTick: boolean;
}

function linkOut(l: LinkRow, pageTitle: string, db: DbRows) {
  const row = db.rows.get(l.row_id);
  return {
    id: l.id,
    pageId: l.page_id,
    pageTitle,
    rowId: l.row_id,
    rowTitle: row?.title ?? '',
    pages: l.pages,
    done: row?.done ?? false,
    missing: !row,
    canTick: db.canTick && !!row,
  };
}

async function stateOf(fileId: string, pageId: string): Promise<TickState | null> {
  return one<TickState>(
    'select field_id as "fieldId", done_value as "doneValue", undone_value as "undoneValue" from file_page_link_states where file_id = $1 and page_id = $2',
    [fileId, pageId],
  ).then((r) => r ?? null);
}

/** A database's cards under this file's tick rule, and whether this person may tick them (edit access, not locked, a usable property). */
async function readRows(fileId: string, pageId: string, access: Access, locked: boolean): Promise<DbRows> {
  const state = await stateOf(fileId, pageId);
  return readDoc(pageId, null, (doc) => ({
    rows: new Map(rowsOfDatabase(doc, state).map((r) => [r.rowId, r])),
    canTick: atLeast(access, 'edit') && !locked && !!tickRule(fieldsOf(doc), state),
  }));
}

const isLocked = async (pageId: string) => !!(await one<{ locked: boolean }>('select locked from pages where id = $1', [pageId]))?.locked;

const putBody = z.object({
  pageId: z.uuid(),
  rowId: z.string().min(1).max(200),
  pages: z.array(z.number().int().min(1).max(10000)).max(2000),
});

const stateBody = z.object({
  pageId: z.uuid(),
  fieldId: z.string().min(1).max(200),
  doneValue: z.string().max(200),
  undoneValue: z.string().max(200).default(''),
});

export async function pageLinkRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);

  app.get('/files/:id/page-links', async (req) => {
    const { id } = parse(idParams, req.params);
    const file = await requireFile(req.user.id, id, false);
    const links = await query<LinkRow & { title: string; deleted_at: Date | null; locked: boolean }>(
      `select l.id, l.page_id, l.row_id, l.pages, p.title, p.deleted_at, p.locked
         from file_page_links l join pages p on p.id = l.page_id
        where l.file_id = $1`,
      [id],
    );
    // Links to databases in the trash, or that this person can't open, are left out.
    const visible = links.filter((l) => !l.deleted_at && (file.access.get(l.page_id) ?? 'none') !== 'none');
    const docs = new Map<string, DbRows>();
    for (const l of visible) {
      if (!docs.has(l.page_id)) docs.set(l.page_id, await readRows(id, l.page_id, file.access.get(l.page_id) ?? 'none', !!l.locked));
    }
    const out = visible.map((l) => ({ link: linkOut(l, l.title, docs.get(l.page_id)!), position: docs.get(l.page_id)!.rows.get(l.row_id)?.position ?? Infinity }));
    out.sort((a, b) => a.link.pageTitle.localeCompare(b.link.pageTitle) || a.link.pageId.localeCompare(b.link.pageId) || a.position - b.position);
    return { links: out.map((o) => o.link) };
  });

  app.put('/files/:id/page-links', async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(putBody, req.body);
    const file = await requireFile(req.user.id, id, true);
    const page = await requireDatabase(file, body.pageId);
    const pages = [...new Set(body.pages)].sort((a, b) => a - b);
    if (!pages.length) {
      await query('delete from file_page_links where file_id = $1 and page_id = $2 and row_id = $3', [id, page.id, body.rowId]);
      return { link: null };
    }
    const rows = await readRows(id, page.id, file.access.get(page.id) ?? 'none', await isLocked(page.id));
    if (!rows.rows.has(body.rowId)) throw new HttpError(404, 'Card not found');
    const link = await one<LinkRow>(
      `insert into file_page_links (file_id, page_id, row_id, pages, created_by) values ($1, $2, $3, $4, $5)
       on conflict (file_id, page_id, row_id) do update set pages = excluded.pages, updated_at = now()
       returning id, page_id, row_id, pages`,
      [id, page.id, body.rowId, pages, req.user.id],
    );
    return { link: linkOut(link!, page.title, rows) };
  });

  app.delete('/files/:id/page-links/:linkId', async (req) => {
    const { id, linkId } = parse(z.object({ id: z.uuid(), linkId: z.uuid() }), req.params);
    await requireFile(req.user.id, id, true);
    const gone = await one('delete from file_page_links where id = $1 and file_id = $2 returning id', [linkId, id]);
    if (!gone) throw new HttpError(404, 'Link not found');
    return { ok: true };
  });

  app.get('/files/:id/page-links/rows', async (req) => {
    const { id } = parse(idParams, req.params);
    const { pageId } = parse(z.object({ pageId: z.uuid() }), req.query);
    const file = await requireFile(req.user.id, id, false);
    const page = await requireDatabase(file, pageId);
    const state = await stateOf(id, page.id);
    const rows = await readDoc(page.id, null, (doc) => rowsOfDatabase(doc, state));
    return { pageTitle: page.title, rows: rows.map((r) => ({ rowId: r.rowId, title: r.title, done: r.done })) };
  });

  app.get('/files/:id/page-links/databases', async (req) => {
    const { id } = parse(idParams, req.params);
    const file = await requireFile(req.user.id, id, false);
    const pages = await query<DbPage>(
      `select id, title, icon from pages
        where workspace_id = $1 and type = any($2::text[]) and deleted_at is null and archived_at is null`,
      [file.workspace_id, [...DATABASE_TYPES]],
    );
    const databases = pages
      .filter((p) => (file.access.get(p.id) ?? 'none') !== 'none')
      .map((p) => ({ pageId: p.id, title: p.title, icon: p.icon ?? '' }))
      .sort((a, b) => a.title.localeCompare(b.title));
    return { databases };
  });

  /** The properties that can mark a card done, the choice saved for this file and database, and the automatic guess. */
  app.get('/files/:id/page-links/fields', async (req) => {
    const { id } = parse(idParams, req.params);
    const { pageId } = parse(z.object({ pageId: z.uuid() }), req.query);
    const file = await requireFile(req.user.id, id, false);
    const page = await requireDatabase(file, pageId);
    const state = await stateOf(id, page.id);
    return readDoc(page.id, null, (doc) => {
      const fields = fieldsOf(doc);
      return { fields: tickFields(fields), state, guess: guessTick(fields) };
    });
  });

  /** Chooses which property and values mean checked and unchecked for this file and database. */
  app.put('/files/:id/page-links/state', async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(stateBody, req.body);
    const file = await requireFile(req.user.id, id, true);
    const page = await requireDatabase(file, body.pageId);
    const field = await readDoc(page.id, null, (doc) => fieldsOf(doc).find((f) => f.id === body.fieldId));
    if (!field) throw new HttpError(400, 'That property is not in this database any more');
    let doneValue = body.doneValue;
    let undoneValue = body.undoneValue;
    if (field.type === 'checkbox') {
      doneValue = 'true';
      undoneValue = 'false';
    } else if (isSelectLike(field)) {
      const ids = new Set((field.options ?? []).map((o) => o.id));
      if (!ids.has(doneValue)) throw new HttpError(400, `Pick the option of “${field.name}” that means done`);
      if (undoneValue !== '' && !ids.has(undoneValue)) throw new HttpError(400, `The option for not done isn't one of “${field.name}”'s options`);
      if (undoneValue === doneValue) throw new HttpError(400, 'Done and not done need different options');
    } else {
      throw new HttpError(400, 'Only a select, status or checkbox property can mark cards done');
    }
    const state = await one<TickState>(
      `insert into file_page_link_states (file_id, page_id, field_id, done_value, undone_value) values ($1, $2, $3, $4, $5)
       on conflict (file_id, page_id) do update set field_id = excluded.field_id, done_value = excluded.done_value,
         undone_value = excluded.undone_value, updated_at = now()
       returning field_id as "fieldId", done_value as "doneValue", undone_value as "undoneValue"`,
      [id, page.id, field.id, doneValue, undoneValue],
    );
    return { state };
  });

  /** Back to the automatic guess for this file and database. */
  app.delete('/files/:id/page-links/state', async (req) => {
    const { id } = parse(idParams, req.params);
    const { pageId } = parse(z.object({ pageId: z.uuid() }), req.query);
    const file = await requireFile(req.user.id, id, true);
    const page = await requireDatabase(file, pageId);
    await query('delete from file_page_link_states where file_id = $1 and page_id = $2', [id, page.id]);
    return { ok: true };
  });

  /** Ticks or unticks a linked card from the PDF: writes its cell in the database like an edit in the table. */
  app.post('/files/:id/page-links/:linkId/done', async (req) => {
    const { id, linkId } = parse(z.object({ id: z.uuid(), linkId: z.uuid() }), req.params);
    const { done } = parse(z.object({ done: z.boolean() }), req.body);
    const file = await requireFile(req.user.id, id, false);
    const link = await one<LinkRow>('select id, page_id, row_id, pages from file_page_links where id = $1 and file_id = $2', [linkId, id]);
    if (!link) throw new HttpError(404, 'Link not found');
    const db = await requireDatabase(file, link.page_id);
    const access = file.access.get(db.id) ?? 'none';
    if (!atLeast(access, 'edit')) throw new HttpError(403, 'You can only view this database, so you can’t tick its cards');
    const page = { ...db, access, workspace_id: file.workspace_id };
    await requireUnlocked(page.id);
    const state = await stateOf(id, page.id);
    const rule = await readDoc(page.id, null, (doc) => tickRule(fieldsOf(doc), state));
    if (!rule) throw new HttpError(400, 'This database has no select, status or checkbox property to mark cards done. Add one, or choose one in the linked cards settings.');
    await updateRowCells(page, req.user, link.row_id, { [rule.fieldId]: tickValue(rule, done) });
    const rows = await readRows(id, page.id, page.access, false);
    return { link: linkOut(link, page.title, rows) };
  });
}
