import { describe, expect, it } from 'vitest'
import {   SylangSymbolManagerCore } from '@sylang/core'
import { contentHash, edgesFromSymbol, parsedFileFromDocument } from './extract'
import type {DocumentSymbols, FileOps, ISylangLogger, SylangSymbol } from '@sylang/core';

function sym(partial: Partial<SylangSymbol> & { name: string }): SylangSymbol {
  return {
    type: 'definition',
    kind: 'requirement',
    fileUri: '/ws/a.req',
    line: 1,
    column: 0,
    children: [],
    indentLevel: 0,
    properties: new Map(),
    ...partial,
  }
}

describe('edgesFromSymbol', () => {
  it('extracts edges from both tokenized and single-string relation values', () => {
    // pre-tokenized form
    const a = sym({
      name: 'REQ_1',
      properties: new Map<string, Array<string>>([['derivedfrom', ['ref', 'safetygoal', 'SG_1']]]),
    })
    expect(edgesFromSymbol(a)).toEqual([
      { src: 'REQ_1', rel: 'derivedfrom', dst: 'SG_1', srcFile: '/ws/a.req', line: 1 },
    ])
    // single-string form (the way the core parser actually stores it)
    const b = sym({
      name: 'REQ_2',
      properties: new Map<string, Array<string>>([['allocatedto', ['ref block PowerStage']]]),
    })
    expect(edgesFromSymbol(b).map((e) => e.dst)).toEqual(['PowerStage'])
  })

  it('ignores config/when/source pseudo-relations', () => {
    const s = sym({
      name: 'REQ_3',
      properties: new Map<string, Array<string>>([
        ['when', ['ref config c_Feat']],
        ['source', ['./file.csv']],
        ['name', ['"hello"']],
      ]),
    })
    expect(edgesFromSymbol(s)).toEqual([])
  })

  it('produces a stable content hash', () => {
    expect(contentHash('abc')).toBe(contentHash('abc'))
    expect(contentHash('abc')).not.toBe(contentHash('abd'))
  })
})

// real parse, mirroring the @sylang/index integration test

class MemFileOps implements FileOps {
  constructor(private readonly files: Map<string, string>) {}
  async readFile(p: string): Promise<string> {
    const c = this.files.get(p)
    if (c === undefined) throw new Error(`no such file: ${p}`)
    return c
  }
  async readDirectory(): Promise<Array<string>> { return [] }
  async fileExists(p: string): Promise<boolean> { return this.files.has(p) }
  async findFiles(): Promise<Array<string>> { return [...this.files.keys()] }
}

const noopLogger: ISylangLogger = {
  l1() {}, l2() {}, l3() {}, debug() {}, info() {}, warn() {}, error() {},
  show() {}, hide() {}, clear() {}, refreshLogLevel() {},
  getCurrentLogLevel() { return 0 }, dispose() {},
}

const SAMPLE_REQ = `hdef requirementset InverterSafetyReqs
  name "Inverter Safety Requirements"
  safetylevel ASIL-D

  def requirement REQ_INV_001
    name "Detect phase over-current within 10ms"
    reqtype safety
    derivedfrom ref safetygoal SG_THERMAL_RUNAWAY
    allocatedto ref block PowerStageController
    implements ref function CurrentMonitor
`

describe('parsedFileFromDocument (real @sylang/core parse)', () => {
  it('extracts symbols + relation edges', async () => {
    const uri = '/ws/InverterSafetyReqs.req'
    const mgr = new SylangSymbolManagerCore(noopLogger, new MemFileOps(new Map([[uri, SAMPLE_REQ]])))
    await mgr.addDocument(uri)
    const doc = mgr.getDocumentSymbols(uri) as DocumentSymbols
    const parsed = parsedFileFromDocument(doc, SAMPLE_REQ)

    expect(parsed.symbols.map((s) => s.id)).toContain('REQ_INV_001')
    const byRel = new Map(parsed.edges.map((e) => [e.rel, e.dst]))
    expect(byRel.get('derivedfrom')).toBe('SG_THERMAL_RUNAWAY')
    expect(byRel.get('allocatedto')).toBe('PowerStageController')
    expect(byRel.get('implements')).toBe('CurrentMonitor')
  })
})
