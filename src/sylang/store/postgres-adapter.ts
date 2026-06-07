/**
 * Postgres/Supabase implementation of the shared {@link StorageAdapter}.
 *
 * Server tier of the Sylang graph store. Mirrors the SQLite adapter in
 * `@sylang/index/sqlite`: hash-keyed incremental reindex, reverse-edge impact
 * (recursive CTE), and tsvector full-text search — see `./migration.sql`.
 *
 * Scoping: every call is scoped by `{ userId, workspace }`. The server uses the
 * service-role client (bypasses RLS), so we pass `userId` explicitly to the SQL
 * functions and filter every table read by it; the RLS policies in the migration
 * guard the anon/browser path.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  IndexedEdge,
  IndexedSymbol,
  ParsedFile,
  ReindexResult,
  SearchHit,
  StorageAdapter,
  StoreSnapshot,
  StoreStats,
  SymbolQuery,
} from './adapter'

export interface StoreContext {
  /** Supabase user id (profiles.id / auth.uid()). */
  userId: string
  /** Workspace key, e.g. "{userId}/{login}/{repo}". */
  workspace: string
}

interface SymbolRow {
  id: string
  file: string
  kind: string
  name: string
  line: number
  props: Record<string, unknown> | null
  body?: string | null
}
interface EdgeRow {
  src: string
  rel: string
  dst: string
  src_file: string
  line: number
}

function rowToSymbol(r: SymbolRow): IndexedSymbol {
  return {
    id: r.id,
    file: r.file,
    kind: r.kind,
    name: r.name,
    line: r.line,
    props: r.props ?? {},
    ...(r.body != null ? { body: r.body } : {}),
  }
}
function rowToEdge(r: EdgeRow): IndexedEdge {
  return { src: r.src, rel: r.rel, dst: r.dst, srcFile: r.src_file, line: r.line }
}

export class PostgresStorageAdapter implements StorageAdapter {
  private _writes = 0
  private _skips = 0

  constructor(
    private readonly db: SupabaseClient,
    private readonly ctx: StoreContext,
  ) {}

  private get uid() {
    return this.ctx.userId
  }
  private get ws() {
    return this.ctx.workspace
  }

  async reindexFile(parsed: ParsedFile): Promise<ReindexResult> {
    const { data: existing, error: selErr } = await this.db
      .from('sylang_files')
      .select('hash')
      .eq('user_id', this.uid)
      .eq('workspace', this.ws)
      .eq('path', parsed.path)
      .maybeSingle()
    if (selErr) throw selErr

    if (existing && (existing).hash === parsed.hash) {
      this._skips += 1
      return { path: parsed.path, changed: false, symbols: 0, edges: 0 }
    }

    const { error } = await this.db.rpc('sylang_reindex_file', {
      p_user_id: this.uid,
      p_workspace: this.ws,
      p_path: parsed.path,
      p_hash: parsed.hash,
      p_mtime: parsed.mtime,
      p_symbols: parsed.symbols.map((s) => ({
        id: s.id,
        file: s.file,
        kind: s.kind,
        name: s.name,
        line: s.line,
        props: s.props,
        body: s.body ?? '',
      })),
      p_edges: parsed.edges.map((e) => ({
        src: e.src,
        rel: e.rel,
        dst: e.dst,
        src_file: e.srcFile,
        line: e.line,
      })),
    })
    if (error) throw error

    this._writes += 1
    return {
      path: parsed.path,
      changed: true,
      symbols: parsed.symbols.length,
      edges: parsed.edges.length,
    }
  }

  async removeFile(path: string): Promise<void> {
    const { error } = await this.db.rpc('sylang_remove_file', {
      p_user_id: this.uid,
      p_workspace: this.ws,
      p_path: path,
    })
    if (error) throw error
  }

  async query(q: SymbolQuery): Promise<Array<IndexedSymbol>> {
    let builder = this.db
      .from('sylang_symbols')
      .select('id, file, kind, name, line, props, body')
      .eq('user_id', this.uid)
      .eq('workspace', this.ws)
    if (q.id !== undefined) builder = builder.eq('id', q.id)
    if (q.kind !== undefined) builder = builder.eq('kind', q.kind)
    if (q.file !== undefined) builder = builder.eq('file', q.file)
    if (q.name !== undefined) builder = builder.eq('name', q.name)
    builder = builder.order('file', { ascending: true }).order('line', { ascending: true })
    if (q.limit !== undefined) {
      const from = q.offset ?? 0
      builder = builder.range(from, from + q.limit - 1)
    }
    const { data, error } = await builder
    if (error) throw error
    return (data as Array<SymbolRow>).map(rowToSymbol)
  }

  async getSymbol(id: string): Promise<IndexedSymbol | undefined> {
    const { data, error } = await this.db
      .from('sylang_symbols')
      .select('id, file, kind, name, line, props, body')
      .eq('user_id', this.uid)
      .eq('workspace', this.ws)
      .eq('id', id)
      .limit(1)
      .maybeSingle()
    if (error) throw error
    return data ? rowToSymbol(data) : undefined
  }

  async impact(id: string, maxDepth = 10): Promise<Array<string>> {
    const { data, error } = await this.db.rpc('sylang_impact', {
      p_user_id: this.uid,
      p_workspace: this.ws,
      p_id: id,
      p_max_depth: maxDepth,
    })
    if (error) throw error
    // setof text → array of scalars (or [{ sylang_impact }] on some PostgREST builds)
    return ((data ?? []) as Array<string | { sylang_impact: string }>).map((row) =>
      typeof row === 'string' ? row : row.sylang_impact,
    )
  }

  async referencesTo(id: string): Promise<Array<IndexedEdge>> {
    const { data, error } = await this.db
      .from('sylang_edges')
      .select('src, rel, dst, src_file, line')
      .eq('user_id', this.uid)
      .eq('workspace', this.ws)
      .eq('dst', id)
    if (error) throw error
    return (data as Array<EdgeRow>).map(rowToEdge)
  }

  async outgoingOf(id: string): Promise<Array<IndexedEdge>> {
    const { data, error } = await this.db
      .from('sylang_edges')
      .select('src, rel, dst, src_file, line')
      .eq('user_id', this.uid)
      .eq('workspace', this.ws)
      .eq('src', id)
    if (error) throw error
    return (data as Array<EdgeRow>).map(rowToEdge)
  }

  async search(text: string, limit = 50): Promise<Array<SearchHit>> {
    const q = text.trim()
    if (!q) return []
    const { data, error } = await this.db.rpc('sylang_search', {
      p_user_id: this.uid,
      p_workspace: this.ws,
      p_query: q,
      p_limit: limit,
    })
    if (error) throw error
    return ((data ?? []) as Array<{
      id: string
      name: string
      file: string
      kind: string
      rank: number
      snippet: string
    }>).map((r) => ({
      id: r.id,
      name: r.name,
      file: r.file,
      kind: r.kind,
      rank: r.rank,
      snippet: r.snippet,
    }))
  }

  async snapshot(): Promise<StoreSnapshot> {
    const [files, syms, edges] = await Promise.all([
      this.db
        .from('sylang_files')
        .select('path, hash, mtime')
        .eq('user_id', this.uid)
        .eq('workspace', this.ws)
        .order('path', { ascending: true }),
      this.db
        .from('sylang_symbols')
        .select('id, file, kind, name, line, props, body')
        .eq('user_id', this.uid)
        .eq('workspace', this.ws)
        .order('file', { ascending: true })
        .order('id', { ascending: true }),
      this.db
        .from('sylang_edges')
        .select('src, rel, dst, src_file, line')
        .eq('user_id', this.uid)
        .eq('workspace', this.ws)
        .order('src_file', { ascending: true })
        .order('src', { ascending: true })
        .order('rel', { ascending: true })
        .order('dst', { ascending: true }),
    ])
    if (files.error) throw files.error
    if (syms.error) throw syms.error
    if (edges.error) throw edges.error
    return {
      files: files.data,
      symbols: (syms.data as Array<SymbolRow>).map(rowToSymbol),
      edges: (edges.data as Array<EdgeRow>).map(rowToEdge),
    }
  }

  async stats(): Promise<StoreStats> {
    const count = async (table: string): Promise<number> => {
      const { count: n, error } = await this.db
        .from(table)
        .select('*', { count: 'exact', head: true })
        .eq('user_id', this.uid)
        .eq('workspace', this.ws)
      if (error) throw error
      return n ?? 0
    }
    const [files, symbols, edges] = await Promise.all([
      count('sylang_files'),
      count('sylang_symbols'),
      count('sylang_edges'),
    ])
    return { files, symbols, edges, writes: this._writes, skips: this._skips }
  }

  async close(): Promise<void> {
    // supabase-js client is shared/stateless — nothing to release.
  }
}
