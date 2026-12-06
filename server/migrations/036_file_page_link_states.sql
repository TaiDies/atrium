-- Which property of a database, and which of its values, mean "done" and "not done" for the cards
-- linked to pages of a PDF file (one choice per file and database). Without a row here the viewer
-- guesses (a status select, a select with a "done" option, else the first checkbox).
-- For a select: done_value / undone_value are option ids ('' = no option). For a checkbox: 'true' / 'false'.
create table if not exists file_page_link_states (
  file_id uuid not null references files(id) on delete cascade,
  page_id uuid not null references pages(id) on delete cascade,
  field_id text not null,
  done_value text not null,
  undone_value text not null default '',
  updated_at timestamptz not null default now(),
  primary key (file_id, page_id)
);
