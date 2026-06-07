/**
 * The request → results bridge used by `POST /api/query`.
 *
 * Factored out of the route so it is unit-testable against any {@link OqlSource}
 * (including {@link MemorySource}) and so the dashboard surface and the agent
 * surface provably run the identical {@link runPlan} engine.
 */
import {
  compileDashQuery,
  runPlan,
  type DashQueryLike,
  type OqlObject,
  type OqlPlan,
  type OqlSource,
} from './oql'

/** A `/api/query` request: exactly ONE of a raw OQL `plan` or a `.dash`-style
 *  `dash` query. Both are JSON-serializable (predicates are declarative). */
export interface QueryRequest {
  plan?: OqlPlan
  dash?: DashQueryLike
}

/** A single result row returned to the caller (the agent / dashboard). */
export interface QueryResultRow {
  id: string
  kind: string
  name: string
  file: string
  line: number
}

function toRow(o: OqlObject): QueryResultRow {
  return { id: o.id, kind: o.kind, name: o.name, file: o.file, line: o.line }
}

function isPlan(p: unknown): p is OqlPlan {
  return (
    typeof p === 'object' &&
    p !== null &&
    typeof (p as OqlPlan).rootType === 'string' &&
    Array.isArray((p as OqlPlan).steps)
  )
}

function isDash(d: unknown): d is DashQueryLike {
  return (
    typeof d === 'object' &&
    d !== null &&
    typeof (d as DashQueryLike).sourcetype === 'string'
  )
}

/** Validate + run a query request against a source. Throws on a malformed body. */
export async function executeQuery(
  req: QueryRequest,
  source: OqlSource,
): Promise<Array<QueryResultRow>> {
  if (req.plan !== undefined) {
    if (!isPlan(req.plan))
      throw new Error('Invalid OQL plan: expected { rootType, steps }')
    const objs = await runPlan(req.plan, source)
    return objs.map(toRow)
  }
  if (req.dash !== undefined) {
    if (!isDash(req.dash))
      throw new Error('Invalid dash query: expected { sourcetype }')
    const objs = await compileDashQuery(req.dash).run(source)
    return objs.map(toRow)
  }
  throw new Error('Query must include either a `plan` or a `dash` query')
}
