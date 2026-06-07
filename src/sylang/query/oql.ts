/**
 * OQL — the Ontology Query Language engine (server tier).
 *
 * ──────────────────────────────────────────────────────────────────────────
 * THIS IS A MIRROR of `@sylang/query` (canonical source in the sylang-core
 * monorepo at packages/query/src). It is vendored here only because
 * `@sylang/query` is not published to npm yet — exactly like `../store` mirrors
 * `@sylang/index`. Once `@sylang/query` is published, replace this with
 * `export * from '@sylang/query'`. Keep the two in sync.
 * ──────────────────────────────────────────────────────────────────────────
 *
 * OQL is a fluent object-set algebra over the graph store. The SAME engine
 * ({@link runPlan}) serves both `POST /api/query` (the agent surface) and the
 * dashboard widgets (see ./dashboard) — one engine, two surfaces. It runs
 * against any {@link StorageAdapter} (the Postgres store here) via
 * {@link AdapterSource}, or over an in-memory snapshot via {@link MemorySource}.
 */
import type { StorageAdapter, IndexedSymbol, IndexedEdge } from '../store'

export interface OqlObject {
  id: string
  kind: string
  name: string
  file: string
  line: number
  props: Record<string, unknown>
}

export type LinkDirection = 'out' | 'in' | 'any'

export type OqlView = Record<string, unknown> & {
  id: string
  kind: string
  name: string
  file: string
  line: number
}

export type WhereFn = (view: OqlView) => boolean

export type WhereOp =
  | '='
  | '!='
  | 'in'
  | 'contains'
  | 'exists'
  | 'missing'
  | '>'
  | '<'
  | '>='
  | '<='

export interface WhereSpec {
  field: string
  op: WhereOp
  value?: string | number | boolean | Array<string | number>
}

export type Predicate = WhereFn | WhereSpec

export type OqlStep =
  | { kind: 'where'; pred: Predicate }
  | { kind: 'linkedTo'; type: string; rel: string; direction: LinkDirection }

export type OqlSelect = 'anchor' | 'current'

export interface OqlPlan {
  rootType: string
  steps: Array<OqlStep>
  select: OqlSelect
  limit?: number
}

// ── type resolution ──────────────────────────────────────────────────────────

export type TypeResolver = (kind: string, type: string) => boolean

export const defaultTypeResolver: TypeResolver = (kind, type) =>
  kind.toLowerCase() === type.toLowerCase()

// ── sources ──────────────────────────────────────────────────────────────────

export interface OqlSource {
  objectsOfType: (type: string) => Promise<Array<OqlObject>>
  getById: (id: string) => Promise<OqlObject | undefined>
  linkedIds: (
    fromId: string,
    rel: string,
    direction: LinkDirection,
  ) => Promise<Array<string>>
  typeMatches: (kind: string, type: string) => boolean
}

function symToObject(s: IndexedSymbol): OqlObject {
  return {
    id: s.id,
    kind: s.kind,
    name: s.name,
    file: s.file,
    line: s.line,
    props: s.props,
  }
}

function relEq(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

function pushTo<K, V>(map: Map<K, Array<V>>, key: K, value: V): void {
  const bucket = map.get(key)
  if (bucket) bucket.push(value)
  else map.set(key, [value])
}

/** Pure in-memory traversal over symbols + edges — the platform-agnostic
 *  fallback used when the store is disabled and by the unit tests. */
export class MemorySource implements OqlSource {
  private readonly byId = new Map<string, OqlObject>()
  private readonly out = new Map<string, Array<IndexedEdge>>()
  private readonly inc = new Map<string, Array<IndexedEdge>>()

  constructor(
    objects: Array<OqlObject>,
    edges: Array<IndexedEdge>,
    private readonly resolveType: TypeResolver = defaultTypeResolver,
  ) {
    for (const o of objects) if (!this.byId.has(o.id)) this.byId.set(o.id, o)
    for (const e of edges) {
      pushTo(this.out, e.src, e)
      pushTo(this.inc, e.dst, e)
    }
  }

  async objectsOfType(type: string): Promise<Array<OqlObject>> {
    const out: Array<OqlObject> = []
    for (const o of this.byId.values())
      if (this.resolveType(o.kind, type)) out.push(o)
    return out
  }

  async getById(id: string): Promise<OqlObject | undefined> {
    return this.byId.get(id)
  }

  async linkedIds(
    fromId: string,
    rel: string,
    direction: LinkDirection,
  ): Promise<Array<string>> {
    const ids: Array<string> = []
    if (direction === 'out' || direction === 'any') {
      for (const e of this.out.get(fromId) ?? [])
        if (relEq(e.rel, rel)) ids.push(e.dst)
    }
    if (direction === 'in' || direction === 'any') {
      for (const e of this.inc.get(fromId) ?? [])
        if (relEq(e.rel, rel)) ids.push(e.src)
    }
    return ids
  }

  typeMatches(kind: string, type: string): boolean {
    return this.resolveType(kind, type)
  }
}

/** Runs OQL against a persistent {@link StorageAdapter} (the Postgres store).
 *  Hops are indexed edge lookups (outgoingOf / referencesTo). */
export class AdapterSource implements OqlSource {
  constructor(
    private readonly adapter: StorageAdapter,
    private readonly resolveType: TypeResolver = defaultTypeResolver,
  ) {}

  async objectsOfType(type: string): Promise<Array<OqlObject>> {
    if (this.resolveType === defaultTypeResolver) {
      const rows = await this.adapter.query({ kind: type.toLowerCase() })
      return rows.map(symToObject)
    }
    const all = await this.adapter.query({})
    return all.filter((s) => this.resolveType(s.kind, type)).map(symToObject)
  }

  async getById(id: string): Promise<OqlObject | undefined> {
    const s = await this.adapter.getSymbol(id)
    return s ? symToObject(s) : undefined
  }

  async linkedIds(
    fromId: string,
    rel: string,
    direction: LinkDirection,
  ): Promise<Array<string>> {
    const ids: Array<string> = []
    if (direction === 'out' || direction === 'any') {
      for (const e of await this.adapter.outgoingOf(fromId))
        if (relEq(e.rel, rel)) ids.push(e.dst)
    }
    if (direction === 'in' || direction === 'any') {
      for (const e of await this.adapter.referencesTo(fromId))
        if (relEq(e.rel, rel)) ids.push(e.src)
    }
    return ids
  }

  typeMatches(kind: string, type: string): boolean {
    return this.resolveType(kind, type)
  }
}

// ── predicate evaluation ─────────────────────────────────────────────────────

export function viewOf(o: OqlObject): OqlView {
  const view: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(o.props)) {
    view[k] = Array.isArray(v) ? (v.length === 1 ? v[0] : v) : v
  }
  view.id = o.id
  view.kind = o.kind
  view.name = o.name
  view.file = o.file
  view.line = o.line
  return view as OqlView
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return v
  if (typeof v === 'string') {
    const n = parseFloat(v)
    return Number.isNaN(n) ? undefined : n
  }
  return undefined
}

function eqValue(field: unknown, value: unknown): boolean {
  if (Array.isArray(field)) return field.some((f) => eqValue(f, value))
  return String(field).toLowerCase() === String(value).toLowerCase()
}

function isPresent(field: unknown): boolean {
  if (field === undefined || field === null) return false
  if (Array.isArray(field)) return field.length > 0
  return String(field).length > 0
}

export function evalSpec(view: OqlView, spec: WhereSpec): boolean {
  const field = view[spec.field]
  switch (spec.op) {
    case 'exists':
      return isPresent(field)
    case 'missing':
      return !isPresent(field)
    case '=':
      return eqValue(field, spec.value)
    case '!=':
      return !eqValue(field, spec.value)
    case 'in': {
      const list = Array.isArray(spec.value) ? spec.value : []
      return list.some((v) => eqValue(field, v))
    }
    case 'contains': {
      const needle = String(spec.value ?? '').toLowerCase()
      if (Array.isArray(field))
        return field.some((f) => String(f).toLowerCase().includes(needle))
      return String(field ?? '')
        .toLowerCase()
        .includes(needle)
    }
    case '>':
    case '<':
    case '>=':
    case '<=': {
      const a = asNumber(Array.isArray(field) ? field[0] : field)
      const b = asNumber(spec.value)
      if (a === undefined || b === undefined) return false
      return spec.op === '>'
        ? a > b
        : spec.op === '<'
          ? a < b
          : spec.op === '>='
            ? a >= b
            : a <= b
    }
    default:
      return false
  }
}

export function evalPredicate(o: OqlObject, pred: Predicate): boolean {
  const view = viewOf(o)
  return typeof pred === 'function' ? pred(view) : evalSpec(view, pred)
}

// ── engine ───────────────────────────────────────────────────────────────────

interface Path {
  anchor: OqlObject
  current: OqlObject
}

/** Execute a plan against a source — anchor-preserving graph-pattern matching. */
export async function runPlan(
  plan: OqlPlan,
  source: OqlSource,
): Promise<Array<OqlObject>> {
  const roots = await source.objectsOfType(plan.rootType)
  let paths: Array<Path> = roots.map((o) => ({ anchor: o, current: o }))

  const cache = new Map<string, OqlObject | undefined>()
  const fetch = async (id: string): Promise<OqlObject | undefined> => {
    if (cache.has(id)) return cache.get(id)
    const o = await source.getById(id)
    cache.set(id, o)
    return o
  }

  for (const step of plan.steps) {
    if (paths.length === 0) break
    if (step.kind === 'where') {
      paths = paths.filter((p) => evalPredicate(p.current, step.pred))
      continue
    }
    const next: Array<Path> = []
    for (const p of paths) {
      const ids = await source.linkedIds(p.current.id, step.rel, step.direction)
      for (const id of ids) {
        const obj = await fetch(id)
        if (obj && source.typeMatches(obj.kind, step.type)) {
          next.push({ anchor: p.anchor, current: obj })
        }
      }
    }
    paths = next
  }

  const picked =
    plan.select === 'current'
      ? paths.map((p) => p.current)
      : paths.map((p) => p.anchor)
  const seen = new Set<string>()
  const out: Array<OqlObject> = []
  for (const o of picked) {
    if (seen.has(o.id)) continue
    seen.add(o.id)
    out.push(o)
    if (plan.limit !== undefined && out.length >= plan.limit) break
  }
  return out
}

// ── fluent builder ───────────────────────────────────────────────────────────

export class ObjectSet {
  constructor(private readonly plan: OqlPlan) {}

  where(pred: Predicate): ObjectSet {
    return new ObjectSet({
      ...this.plan,
      steps: [...this.plan.steps, { kind: 'where', pred }],
    })
  }

  linkedTo(
    type: string,
    rel: string,
    direction: LinkDirection = 'any',
  ): ObjectSet {
    return new ObjectSet({
      ...this.plan,
      steps: [...this.plan.steps, { kind: 'linkedTo', type, rel, direction }],
    })
  }

  select(what: OqlSelect): ObjectSet {
    return new ObjectSet({ ...this.plan, select: what })
  }

  limit(n: number): ObjectSet {
    return new ObjectSet({ ...this.plan, limit: n })
  }

  toPlan(): OqlPlan {
    return this.plan
  }

  run(source: OqlSource): Promise<Array<OqlObject>> {
    return runPlan(this.plan, source)
  }

  async ids(source: OqlSource): Promise<Array<string>> {
    return (await this.run(source)).map((o) => o.id)
  }

  async count(source: OqlSource): Promise<number> {
    return (await this.run(source)).length
  }
}

export function objects(type: string): ObjectSet {
  return new ObjectSet({ rootType: type, steps: [], select: 'anchor' })
}

// ── .dash compiler (shared with the dashboard surface) ───────────────────────

export interface DashCorrelate {
  nodeType: string
  via: string
  direction?: 'forward' | 'reverse'
}

export interface DashQueryLike {
  sourcetype: string
  where?: WhereSpec | Array<WhereSpec>
  correlate?: Array<DashCorrelate>
  select?: OqlSelect
}

export function compileDashQuery(dq: DashQueryLike): ObjectSet {
  let set = objects(dq.sourcetype)
  const wheres =
    dq.where === undefined
      ? []
      : Array.isArray(dq.where)
        ? dq.where
        : [dq.where]
  for (const w of wheres) set = set.where(w)
  for (const c of dq.correlate ?? []) {
    set = set.linkedTo(
      c.nodeType,
      c.via,
      c.direction === 'reverse' ? 'in' : 'out',
    )
  }
  return set.select(dq.select ?? 'anchor')
}
