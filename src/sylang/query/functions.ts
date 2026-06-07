/**
 * Functions SDK (server tier) — mirror of `@sylang/query`'s functions module.
 *
 * Registerable derived-property / validation functions shared by BOTH Actions
 * (preconditions) and dashboards. The ASIL roll-up is registered once and reused
 * by {@link setSafetyLevelPrecondition} (the Action-side rule) and
 * {@link asilCoverage} (the dashboard metric) so the two can never drift. ASIL
 * ranking is delegated to `@sylang/core` for a single source of truth.
 */
import { compareSafetyLevels, getSafetyLevelInfo } from '@sylang/core'
import { objects, type OqlObject, type OqlSource } from './oql'

export interface FunctionContext {
  object: OqlObject
  source: OqlSource
  args?: Record<string, unknown>
}

export type OntologyFunction<T = unknown> = (
  ctx: FunctionContext,
) => Promise<T> | T

export class FunctionRegistry {
  private readonly fns = new Map<string, OntologyFunction>()

  register<T>(id: string, fn: OntologyFunction<T>): this {
    this.fns.set(id, fn as OntologyFunction)
    return this
  }

  has(id: string): boolean {
    return this.fns.has(id)
  }

  async call<T>(id: string, ctx: FunctionContext): Promise<T> {
    const fn = this.fns.get(id)
    if (!fn) throw new Error(`Unknown ontology function: ${id}`)
    return (await fn(ctx)) as T
  }

  list(): Array<string> {
    return [...this.fns.keys()]
  }
}

export const ASIL_ROLLUP = 'safety.asilRollup'

const SAFETY_PROPS = ['safetylevel', 'asil', 'asillevel']

export function readSafetyLevel(o: OqlObject): string {
  for (const key of SAFETY_PROPS) {
    const v = o.props[key]
    const s = Array.isArray(v) ? v[0] : v
    if (typeof s === 'string' && s.trim()) return s.trim()
  }
  return 'QM'
}

export function maxSafetyLevel(a: string, b: string): string {
  return compareSafetyLevels(a, b) >= 0 ? a : b
}

export function safetyRank(level: string): number {
  return getSafetyLevelInfo(level).rank
}

export interface AsilRollup {
  own: string
  required: string
  effective: string
  monotonic: boolean
}

export async function asilRollup(
  ctx: FunctionContext,
  maxDepth = 32,
): Promise<AsilRollup> {
  const { object, source } = ctx
  const own = readSafetyLevel(object)
  let required = 'QM'

  const seen = new Set<string>([object.id])
  let frontier = [object.id]
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const nextFrontier: Array<string> = []
    for (const id of frontier) {
      const parentIds = await source.linkedIds(id, 'derivedfrom', 'out')
      for (const pid of parentIds) {
        if (seen.has(pid)) continue
        seen.add(pid)
        nextFrontier.push(pid)
        const parent = await source.getById(pid)
        if (parent) required = maxSafetyLevel(required, readSafetyLevel(parent))
      }
    }
    frontier = nextFrontier
  }

  const effective = maxSafetyLevel(own, required)
  return {
    own,
    required,
    effective,
    monotonic: compareSafetyLevels(own, required) >= 0,
  }
}

export function registerStandardFunctions(
  registry: FunctionRegistry,
): FunctionRegistry {
  return registry.register<AsilRollup>(ASIL_ROLLUP, (ctx) => asilRollup(ctx))
}

export function createStandardRegistry(): FunctionRegistry {
  return registerStandardFunctions(new FunctionRegistry())
}

// ── Action-side consumer: setSafetyLevel precondition ────────────────────────

const KNOWN_LEVELS = new Set([
  'QM',
  'ASIL-A',
  'ASIL-B',
  'ASIL-C',
  'ASIL-D',
  'SIL-1',
  'SIL-2',
  'SIL-3',
  'SIL-4',
  'DAL-A',
  'DAL-B',
  'DAL-C',
  'DAL-D',
  'DAL-E',
])

export interface Violation {
  message: string
  code: string
}

/** Precondition for `setSafetyLevel(object, proposed)` — reuses {@link ASIL_ROLLUP}. */
export async function setSafetyLevelPrecondition(
  registry: FunctionRegistry,
  source: OqlSource,
  object: OqlObject,
  proposed: string,
): Promise<Array<Violation>> {
  if (!KNOWN_LEVELS.has(proposed)) {
    return [
      {
        message: `'${proposed}' is not a valid safety level`,
        code: 'asil-enum',
      },
    ]
  }
  const rollup = await registry.call<AsilRollup>(ASIL_ROLLUP, {
    object,
    source,
  })
  if (compareSafetyLevels(proposed, rollup.required) < 0) {
    return [
      {
        message:
          `safety level ${proposed} (rank ${safetyRank(proposed)}) is below ` +
          `${rollup.required} required by a derivedfrom parent (rank ${safetyRank(rollup.required)})`,
        code: 'asil-monotonicity',
      },
    ]
  }
  return []
}

// ── dashboard-side consumer: coverage by effective ASIL ──────────────────────

export interface AsilCoverageBucket {
  level: string
  total: number
  verified: number
  coverage: number
}

export interface AsilCoverageReport {
  buckets: Array<AsilCoverageBucket>
  total: number
  verified: number
  coverage: number
}

/** Coverage-by-effective-ASIL dashboard metric — reuses {@link ASIL_ROLLUP}. */
export async function asilCoverage(
  registry: FunctionRegistry,
  source: OqlSource,
  opts: { sourceType?: string; verifyRel?: string; verifyType?: string } = {},
): Promise<AsilCoverageReport> {
  const sourceType = opts.sourceType ?? 'Requirement'
  const verifyRel = opts.verifyRel ?? 'verifiedby'
  const verifyType = opts.verifyType ?? 'Test'

  const requirements = await source.objectsOfType(sourceType)
  const buckets = new Map<string, { total: number; verified: number }>()
  let total = 0
  let verified = 0

  for (const req of requirements) {
    const rollup = await registry.call<AsilRollup>(ASIL_ROLLUP, {
      object: req,
      source,
    })
    const isVerified =
      (await objects(sourceType)
        .where({ field: 'id', op: '=', value: req.id })
        .linkedTo(verifyType, verifyRel)
        .select('current')
        .count(source)) > 0

    const bucket = buckets.get(rollup.effective) ?? { total: 0, verified: 0 }
    bucket.total += 1
    if (isVerified) bucket.verified += 1
    buckets.set(rollup.effective, bucket)

    total += 1
    if (isVerified) verified += 1
  }

  const report: Array<AsilCoverageBucket> = [...buckets.entries()]
    .map(([level, b]) => ({
      level,
      total: b.total,
      verified: b.verified,
      coverage: b.total === 0 ? 1 : b.verified / b.total,
    }))
    .sort((a, b) => a.level.localeCompare(b.level))

  return {
    buckets: report,
    total,
    verified,
    coverage: total === 0 ? 1 : verified / total,
  }
}
