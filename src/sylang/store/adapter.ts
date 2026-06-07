/**
 * Sylang persistent graph store — the shared StorageAdapter contract.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * THIS IS A MIRROR of `@sylang/index`'s `types.ts` (the canonical source lives
 * in the sylang-core monorepo at packages/index/src/types.ts). It is vendored
 * here only because `@sylang/index` is not published to npm yet; once it is,
 * replace this file with `export * from '@sylang/index'`. Keep the two in sync.
 * ──────────────────────────────────────────────────────────────────────────
 *
 * One interface, two implementations:
 *   - SQLite (better-sqlite3) for local VSCode / CLI — in `@sylang/index/sqlite`.
 *   - Postgres/Supabase for the server tier — `./postgres-adapter` here.
 *
 * Files remain the source of truth; the store is a derived, incrementally
 * maintained materialized view.
 */

export interface IndexedSymbol {
  id: string
  file: string
  kind: string
  name: string
  line: number
  props: Record<string, unknown>
  body?: string
}

export interface IndexedEdge {
  src: string
  rel: string
  dst: string
  srcFile: string
  line: number
}

export interface ParsedFile {
  path: string
  hash: string
  mtime: number
  symbols: Array<IndexedSymbol>
  edges: Array<IndexedEdge>
}

export interface ReindexResult {
  path: string
  changed: boolean
  symbols: number
  edges: number
}

export interface SymbolQuery {
  id?: string
  kind?: string
  file?: string
  name?: string
  limit?: number
  offset?: number
}

export interface SearchHit {
  id: string
  name: string
  file: string
  kind: string
  snippet?: string
  /** Relevance rank — lower is better (bm25 convention). */
  rank: number
}

export interface StoreStats {
  files: number
  symbols: number
  edges: number
  writes: number
  skips: number
}

export interface StoreSnapshot {
  files: Array<{ path: string; hash: string; mtime: number }>
  symbols: Array<IndexedSymbol>
  edges: Array<IndexedEdge>
}

export interface StorageAdapter {
  reindexFile: (parsed: ParsedFile) => Promise<ReindexResult>
  removeFile: (path: string) => Promise<void>
  query: (q: SymbolQuery) => Promise<Array<IndexedSymbol>>
  getSymbol: (id: string) => Promise<IndexedSymbol | undefined>
  impact: (id: string, maxDepth?: number) => Promise<Array<string>>
  referencesTo: (id: string) => Promise<Array<IndexedEdge>>
  outgoingOf: (id: string) => Promise<Array<IndexedEdge>>
  search: (text: string, limit?: number) => Promise<Array<SearchHit>>
  snapshot: () => Promise<StoreSnapshot>
  stats: () => Promise<StoreStats>
  close: () => Promise<void>
}
