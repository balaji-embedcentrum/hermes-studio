/**
 * Sylang OQL (server tier) — public surface.
 *
 * Mirror of `@sylang/query` (vendored until published, like `../store`). The
 * single OQL engine here backs both `POST /api/query` (agent surface) and the
 * dashboard widgets — one engine, two surfaces.
 */
export * from './oql'
export * from './functions'
export * from './dashboard'
export * from './execute'
export { getQuerySource } from './source-factory'
