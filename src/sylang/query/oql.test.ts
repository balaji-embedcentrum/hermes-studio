import { describe, it, expect, vi } from 'vitest'
import type { IndexedEdge } from '../store'
import { MemorySource, objects, runPlan, type OqlObject } from './oql'
import { executeQuery } from './execute'
import { dashWidget, coverageWidget } from './dashboard'
import {
  ASIL_ROLLUP,
  FunctionRegistry,
  asilRollup,
  setSafetyLevelPrecondition,
} from './functions'

// ── demo graph (mirrors the @sylang/query fixture) ───────────────────────────

function obj(
  id: string,
  kind: string,
  props: Record<string, unknown> = {},
): OqlObject {
  return { id, kind, name: id, file: `${id}.${kind}`, line: 1, props }
}
function edge(src: string, rel: string, dst: string): IndexedEdge {
  return { src, rel, dst, srcFile: `${src}.x`, line: 1 }
}

const objectsList: Array<OqlObject> = [
  obj('BrakeECU', 'block'),
  obj('SteeringECU', 'block'),
  obj('REQ_BRAKE_D', 'requirement', { asil: ['ASIL-D'] }),
  obj('REQ_BRAKE_B', 'requirement', { asil: ['ASIL-B'] }),
  obj('REQ_STEER_D', 'requirement', { asil: ['ASIL-D'] }),
  obj('REQ_GOAL', 'requirement', { asil: ['ASIL-D'] }),
  obj('REQ_DERIVED', 'requirement', { asil: ['ASIL-B'] }),
  obj('TST_BRAKE', 'test'),
  obj('TST_BRAKE_B', 'test'),
  obj('TST_STEER', 'test'),
  obj('TST_DERIVED', 'test'),
]

const edges: Array<IndexedEdge> = [
  edge('REQ_BRAKE_D', 'allocatedto', 'BrakeECU'),
  edge('REQ_BRAKE_D', 'verifiedby', 'TST_BRAKE'),
  edge('REQ_BRAKE_B', 'allocatedto', 'BrakeECU'),
  edge('REQ_BRAKE_B', 'verifiedby', 'TST_BRAKE_B'),
  edge('REQ_STEER_D', 'allocatedto', 'SteeringECU'),
  edge('REQ_STEER_D', 'verifiedby', 'TST_STEER'),
  edge('REQ_DERIVED', 'derivedfrom', 'REQ_GOAL'),
  edge('REQ_DERIVED', 'verifiedby', 'TST_DERIVED'),
]

const source = (): MemorySource => new MemorySource(objectsList, edges)
const byId = (id: string): OqlObject => objectsList.find((o) => o.id === id)!

describe('OQL multi-hop query', () => {
  it('finds tests verifying ASIL-D requirements allocated to BrakeECU', async () => {
    const tests = await objects('Test')
      .linkedTo('Requirement', 'verifiedby')
      .where((r) => r.asil === 'ASIL-D')
      .linkedTo('Block', 'allocatedto')
      .where((b) => b.name === 'BrakeECU')
      .run(source())
    expect(tests.map((t) => t.id)).toEqual(['TST_BRAKE'])
  })
})

describe('the /api/query surface and the dashboard widget share ONE engine', () => {
  it('executeQuery (agent surface) and dashWidget (dashboard) return identical results', async () => {
    const dash = {
      sourcetype: 'Requirement',
      where: { field: 'asil', op: '=' as const, value: 'ASIL-D' },
      correlate: [
        {
          nodeType: 'Block',
          via: 'allocatedto',
          direction: 'forward' as const,
        },
      ],
    }

    // Agent surface: the exact body POST /api/query would pass to executeQuery.
    const viaApi = await executeQuery({ dash }, source())
    // Dashboard surface: the widget compiles the same query through OQL.
    const viaWidget = await dashWidget(source(), dash)

    expect(viaApi.map((r) => r.id).sort()).toEqual(
      viaWidget.map((o) => o.id).sort(),
    )
    expect(viaApi.map((r) => r.id).sort()).toEqual([
      'REQ_BRAKE_D',
      'REQ_STEER_D',
    ])
  })

  it('executeQuery runs a raw OQL plan through the same runPlan engine', async () => {
    const plan = objects('Test')
      .linkedTo('Requirement', 'verifiedby')
      .where({ field: 'asil', op: '=', value: 'ASIL-D' })
      .linkedTo('Block', 'allocatedto')
      .where({ field: 'name', op: '=', value: 'BrakeECU' })
      .toPlan()

    const viaApi = await executeQuery({ plan }, source())
    const viaEngine = await runPlan(plan, source())
    expect(viaApi.map((r) => r.id)).toEqual(viaEngine.map((o) => o.id))
    expect(viaApi.map((r) => r.id)).toEqual(['TST_BRAKE'])
  })

  it('rejects a malformed request body', async () => {
    await expect(executeQuery({}, source())).rejects.toThrow(/plan.*or.*dash/i)
  })
})

describe('one registered ASIL roll-up, reused by a precondition AND a dashboard', () => {
  it('the same registered function backs setSafetyLevel and the coverage widget', async () => {
    const impl = vi.fn(asilRollup)
    const registry = new FunctionRegistry().register(ASIL_ROLLUP, impl)

    // Action precondition surface.
    const tooLow = await setSafetyLevelPrecondition(
      registry,
      source(),
      byId('REQ_DERIVED'),
      'ASIL-B',
    )
    expect(tooLow.map((v) => v.code)).toEqual(['asil-monotonicity'])
    const afterPrecondition = impl.mock.calls.length
    expect(afterPrecondition).toBeGreaterThan(0)

    // Dashboard surface — same registry, same registered function.
    const report = await coverageWidget(source(), registry)
    expect(impl.mock.calls.length).toBeGreaterThan(afterPrecondition)

    const dBucket = report.buckets.find((b) => b.level === 'ASIL-D')
    expect(dBucket?.total).toBe(4) // incl. REQ_DERIVED promoted from ASIL-B
    expect(dBucket?.verified).toBe(3)
    expect(report.coverage).toBeCloseTo(0.8)
  })
})
