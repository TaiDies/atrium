import type { FastifyInstance } from 'fastify';
import * as Y from 'yjs';
import { z } from 'zod';
import { type Access, accessMap, atLeast, requireMember } from '../access.js';
import { requireUser } from '../auth.js';
import { readDoc } from '../blocks.js';
import { DATABASE_TYPES } from '../collab.js';
import { one, query } from '../db.js';
import { type FieldInfo, fieldsOf, isDoneOption, statusFieldOf } from '../docIndex.js';
import { HttpError, idParams, parse } from '../util.js';

/*
 * Links from pages of a PDF file to cards of a database ("pages 12-14 belong to this card"), so the PDF
 * viewer can hide the pages of cards that are done. Only links: the PDF and its drawings never change.
 */

const isDatabase = (type: string) => (DATABASE_TYPES as readonly string[]).includes(type);

interface RowInfo {
  rowId: string;
  title: string;
  done: boolean;
  position: number;
}

/** The cards of a database document, in database order, with their title and whether they're done. */
export function rowsOfDatabase(doc: Y.Doc): RowInfo[] {
  const fields = fieldsOf(doc);
  // Title: the main property, then other text properties, taking the first one the card has filled in
  // (an imported table can end up with an empty main property beside the one that holds the names).
  const titleFields: FieldInfo[] = [...fields.filter((f) => f.primary), ...fields.filter((f) => !f.primary && f.type === 'text')];
  // Done: a status property; else a select that has an option meaning done (a "Status" column named in
  // another language, beside other selects); else the usual status guess; else the first checkbox.
  const status =
    fields.find((f) => f.type === 'select' && f.status) ??
    fields.find((f) => f.type === 'select' && (f.options ?? []).some((o) => isDoneOption(f, o))) ??
    statusFieldOf(fields);
  const checkbox = status ? undefined : fields.find((f) => f.type === 'checkbox');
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
      let done = false;
      if (status) {
        const option = status.options?.find((o) => o.id === cells[status.id]);
        done = !!option && isDoneOption(status, option);
      } else if (checkbox) {
        done = cells[checkbox.id] === true;
      }
      out.push({ rowId: String(r.get('id')), title, done, position: out.length });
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

function linkOut(l: LinkRow, pageTitle: string, rows: Map<string, RowInfo>) {
  const row = rows.get(l.row_id);
  return {
    id: l.id,
    pageId: l.page_id,
    pageTitle,
    rowId: l.row_id,
    rowTitle: row?.title ?? '',
    pages: l.pages,
    done: row?.done ?? false,
    missing: !row,
  };
}

const readRows = (pageId: string) => readDoc(pageId, null, (doc) => new Map(rowsOfDatabase(doc).map((r) => [r.rowId, r])));

const putBody = z.object({
  pageId: z.uuid(),
  rowId: z.string().min(1).max(200),
  pages: z.array(z.number().int().min(1).max(10000)).max(2000),
});

export async function pageLinkRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);

  app.get('/files/:id/page-links', async (req) => {
    const { id } = parse(idParams, req.params);
    const file = await requireFile(req.user.id, id, false);
    const links = await query<LinkRow & { title: string; deleted_at: Date | null }>(
      `select l.id, l.page_id, l.row_id, l.pages, p.title, p.deleted_at
         from file_page_links l join pages p on p.id = l.page_id
        where l.file_id = $1`,
      [id],
    );
    // Links to databases in the trash, or that this person can't open, are left out.
    const visible = links.filter((l) => !l.deleted_at && (file.access.get(l.page_id) ?? 'none') !== 'none');
    const docs = new Map<string, Map<string, RowInfo>>();
    for (const pageId of new Set(visible.map((l) => l.page_id))) docs.set(pageId, await readRows(pageId));
    const out = visible.map((l) => ({ link: linkOut(l, l.title, docs.get(l.page_id)!), position: docs.get(l.page_id)!.get(l.row_id)?.position ?? Infinity }));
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
    const rows = await readRows(page.id);
    if (!rows.has(body.rowId)) throw new HttpError(404, 'Card not found');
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
    const rows = await readDoc(page.id, null, rowsOfDatabase);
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
}
