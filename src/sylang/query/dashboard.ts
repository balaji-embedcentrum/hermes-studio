/**
 * Dashboard widgets, powered by OQL.
 *
 * These are the dashboard-surface callers of the SAME {@link runPlan} engine
 * that `POST /api/query` uses. A widget is just an OQL query (or a Functions-SDK
 * metric built on OQL) — there is no second query implementation. This is the
 * concrete "a dashboard widget and an agent /api/query call use the same engine"
 * guarantee.
 */
import {
  compileDashQuery,
  type DashQueryLike,
  type OqlObject,
  type OqlSource,
} from './oql'
import {
  asilCoverage,
  createStandardRegistry,
  type AsilCoverageReport,
  type FunctionRegistry,
} from './functions'

/** A table/chart widget defined by a `.dash`-style query, run through OQL. */
export async function dashWidget(
  source: OqlSource,
  query: DashQueryLike,
): Promise<Array<OqlObject>> {
  return compileDashQuery(query).run(source)
}

/**
 * The ASIL-coverage widget — reuses the registered ASIL roll-up (the very same
 * function the `setSafetyLevel` Action precondition calls). Pass a shared
 * `registry` to make the reuse explicit; otherwise a standard one is created.
 */
export async function coverageWidget(
  source: OqlSource,
  registry: FunctionRegistry = createStandardRegistry(),
): Promise<AsilCoverageReport> {
  return asilCoverage(registry, source)
}
