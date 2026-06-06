/**
 * Sylang persistent graph store (server tier) — public surface.
 *
 * Same StorageAdapter contract as `@sylang/index` (SQLite); this is the
 * Postgres/Supabase implementation plus the incremental-reindex wiring.
 */
export * from './adapter'
export * from './extract'
export { PostgresStorageAdapter, type StoreContext } from './postgres-adapter'
export {
  isStoreEnabled,
  getStore,
  reindexSingleFile,
  removeSingleFile,
  reindexFromToolFrame,
} from './reindex-service'
