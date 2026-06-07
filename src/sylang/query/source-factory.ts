/**
 * Build an {@link OqlSource} backed by the persistent Postgres store.
 *
 * Gated behind the same `SYLANG_STORE_ENABLED` flag as the rest of the store
 * wiring: returns `null` when the store is disabled (the caller then responds
 * that querying is unavailable) rather than silently returning empty results.
 */
import { getStore, isStoreEnabled, type StoreContext } from '../store'
import { AdapterSource, type OqlSource, type TypeResolver } from './oql'

/** An {@link AdapterSource} over the user's Postgres-backed graph store, or
 *  `null` when the store is disabled / unconfigured. */
export function getQuerySource(
  ctx: StoreContext,
  resolver?: TypeResolver,
): OqlSource | null {
  if (!isStoreEnabled()) return null
  return new AdapterSource(getStore(ctx), resolver)
}
