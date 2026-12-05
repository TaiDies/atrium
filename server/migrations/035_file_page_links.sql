-- Links from pages of a PDF file to cards (rows) of a database, so the PDF viewer can hide the pages
-- of cards that are done. Only a list of links: the PDF and its drawings are never changed.
create table if not exists file_page_links (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references files(id) on delete cascade,
  page_id uuid not null references pages(id) on delete cascade,
  row_id text not null,
  pages integer[] not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (file_id, page_id, row_id)
);
create index if not exists file_page_links_file_idx on file_page_links (file_id);
