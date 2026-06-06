-- =============================================================================
-- Sylang persistent graph store — Postgres/Supabase schema.
--
-- This is the SERVER-tier implementation of the same StorageAdapter contract
-- that @sylang/index implements with SQLite for local/VSCode/CLI use. The files
-- remain the source of truth; these tables are a derived, incrementally
-- maintained materialized view.
--
-- Isolation: per-user RLS (user_id = auth.uid()) plus an explicit `workspace`
-- column ("{userId}/{login}/{repo}") so one user can hold many repos. The server
-- uses the service-role key (which bypasses RLS) and ALWAYS scopes every call by
-- user_id explicitly; the RLS policies protect the anon/browser path.
--
-- Apply with: psql "$DATABASE_URL" -f src/sylang/store/migration.sql
--             (or paste into the Supabase SQL editor).
-- =============================================================================

-- ── tables ──────────────────────────────────────────────────────────────────

create table if not exists sylang_files (
  user_id   uuid   not null default auth.uid(),
  workspace text   not null,
  path      text   not null,
  hash      text   not null,
  mtime     bigint not null default 0,
  primary key (user_id, workspace, path)
);

create table if not exists sylang_symbols (
  user_id   uuid  not null default auth.uid(),
  workspace text  not null,
  id        text  not null,
  file      text  not null,
  kind      text  not null,
  name      text  not null,
  line      int   not null,
  props     jsonb not null default '{}'::jsonb,
  body      text  not null default '',
  tsv tsvector generated always as (
    to_tsvector('english', coalesce(name, '') || ' ' || coalesce(body, ''))
  ) stored,
  primary key (user_id, workspace, file, id)
);
create index if not exists ix_sylang_symbols_tsv  on sylang_symbols using gin (tsv);
create index if not exists ix_sylang_symbols_id   on sylang_symbols (user_id, workspace, id);
create index if not exists ix_sylang_symbols_kind on sylang_symbols (user_id, workspace, kind);

create table if not exists sylang_edges (
  user_id   uuid not null default auth.uid(),
  workspace text not null,
  src       text not null,
  rel       text not null,
  dst       text not null,
  src_file  text not null,
  line      int  not null
);
create index if not exists ix_sylang_edges_dst     on sylang_edges (user_id, workspace, dst);
create index if not exists ix_sylang_edges_src     on sylang_edges (user_id, workspace, src);
create index if not exists ix_sylang_edges_srcfile on sylang_edges (user_id, workspace, src_file);

-- ── row-level security ──────────────────────────────────────────────────────

alter table sylang_files   enable row level security;
alter table sylang_symbols enable row level security;
alter table sylang_edges   enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where tablename = 'sylang_files'   and policyname = 'own_rows') then
    create policy own_rows on sylang_files   using (user_id = auth.uid()) with check (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where tablename = 'sylang_symbols' and policyname = 'own_rows') then
    create policy own_rows on sylang_symbols using (user_id = auth.uid()) with check (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where tablename = 'sylang_edges'   and policyname = 'own_rows') then
    create policy own_rows on sylang_edges   using (user_id = auth.uid()) with check (user_id = auth.uid());
  end if;
end$$;

-- ── atomic incremental reindex of a single file ─────────────────────────────
-- Replaces that file's rows in one transaction. Symbols/edges arrive as JSON
-- arrays matching IndexedSymbol / IndexedEdge.

create or replace function sylang_reindex_file(
  p_user_id   uuid,
  p_workspace text,
  p_path      text,
  p_hash      text,
  p_mtime     bigint,
  p_symbols   jsonb,
  p_edges     jsonb
) returns void
language plpgsql
as $$
begin
  delete from sylang_symbols where user_id = p_user_id and workspace = p_workspace and file = p_path;
  delete from sylang_edges   where user_id = p_user_id and workspace = p_workspace and src_file = p_path;
  delete from sylang_files   where user_id = p_user_id and workspace = p_workspace and path = p_path;

  insert into sylang_files (user_id, workspace, path, hash, mtime)
  values (p_user_id, p_workspace, p_path, p_hash, p_mtime);

  insert into sylang_symbols (user_id, workspace, id, file, kind, name, line, props, body)
  select p_user_id, p_workspace,
         e->>'id', e->>'file', e->>'kind', e->>'name', (e->>'line')::int,
         coalesce(e->'props', '{}'::jsonb), coalesce(e->>'body', '')
  from jsonb_array_elements(coalesce(p_symbols, '[]'::jsonb)) e
  on conflict (user_id, workspace, file, id) do update
    set kind = excluded.kind, name = excluded.name, line = excluded.line,
        props = excluded.props, body = excluded.body;

  insert into sylang_edges (user_id, workspace, src, rel, dst, src_file, line)
  select p_user_id, p_workspace,
         e->>'src', e->>'rel', e->>'dst', e->>'src_file', (e->>'line')::int
  from jsonb_array_elements(coalesce(p_edges, '[]'::jsonb)) e;
end$$;

create or replace function sylang_remove_file(
  p_user_id uuid, p_workspace text, p_path text
) returns void
language plpgsql
as $$
begin
  delete from sylang_symbols where user_id = p_user_id and workspace = p_workspace and file = p_path;
  delete from sylang_edges   where user_id = p_user_id and workspace = p_workspace and src_file = p_path;
  delete from sylang_files   where user_id = p_user_id and workspace = p_workspace and path = p_path;
end$$;

-- ── transitive referrers (impact) via recursive CTE ─────────────────────────

create or replace function sylang_impact(
  p_user_id uuid, p_workspace text, p_id text, p_max_depth int
) returns setof text
language sql
stable
as $$
  with recursive imp(id, d) as (
    select p_id, 0
    union
    select e.src, imp.d + 1
    from sylang_edges e
    join imp on e.dst = imp.id
    where e.user_id = p_user_id and e.workspace = p_workspace and imp.d < p_max_depth
  )
  select distinct id from imp where id <> p_id;
$$;

-- ── full-text search (tsvector) ─────────────────────────────────────────────
-- `rank` is returned negated so that, like the SQLite (bm25) adapter, LOWER is
-- better and callers can sort ascending uniformly.

create or replace function sylang_search(
  p_user_id uuid, p_workspace text, p_query text, p_limit int
) returns table (id text, name text, file text, kind text, rank real, snippet text)
language sql
stable
as $$
  select s.id, s.name, s.file, s.kind,
         (-ts_rank(s.tsv, q))::real as rank,
         ts_headline('english', s.body, q,
                     'StartSel=[,StopSel=],MaxWords=12,MinWords=4,MaxFragments=1') as snippet
  from sylang_symbols s, websearch_to_tsquery('english', p_query) q
  where s.user_id = p_user_id and s.workspace = p_workspace and s.tsv @@ q
  order by rank asc
  limit p_limit;
$$;
