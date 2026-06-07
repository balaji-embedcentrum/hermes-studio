import { describe, it, expect } from 'vitest'
import { decide, canRead, denialMessage, definePolicy } from './policy'
import {
  resolveActorRoles,
  loadGovernanceConfigFromEnv,
  DEFAULT_GOVERNANCE_POLICY,
  BASELINE_ROLE,
} from './roles'
import { parseAuditLog, provenance, summarizeChange, type AuditRecord } from './audit'
import { snapshotFromParsed, isSylangFile, buildAsOfSnapshot, type GitProvider } from './as-of'

describe('role → policy mapping (brand-agnostic)', () => {
  it('gives every authenticated user the baseline engineer role', () => {
    expect(resolveActorRoles({ userId: 'u1' }, {})).toEqual([BASELINE_ROLE])
  })

  it('grants safety via the allowlist, matching id / email / login', () => {
    const cfg = { safety: ['safety@acme.com', 'octo-safety'] }
    expect(resolveActorRoles({ userId: 'u1', email: 'safety@acme.com' }, cfg)).toContain('safety')
    expect(resolveActorRoles({ userId: 'u2', githubLogin: 'octo-safety' }, cfg)).toContain('safety')
    expect(resolveActorRoles({ userId: 'safety@acme.com' }, cfg)).toContain('safety')
    // Case-insensitive.
    expect(resolveActorRoles({ userId: 'u3', email: 'SAFETY@ACME.COM' }, cfg)).toContain('safety')
    // A non-listed user gets only the baseline.
    expect(resolveActorRoles({ userId: 'u4', email: 'eng@acme.com' }, cfg)).toEqual([BASELINE_ROLE])
  })

  it('loads allowlists from env', () => {
    const cfg = loadGovernanceConfigFromEnv({
      SYLANG_SAFETY_USERS: 'a@x.com, b@x.com',
      SYLANG_ADMIN_USERS: 'admin@x.com',
    })
    expect(cfg.safety).toEqual(['a@x.com', 'b@x.com'])
    expect(cfg.admin).toEqual(['admin@x.com'])
  })
})

describe('default governance policy — only Safety may change safetylevel', () => {
  const safetyChange = { action: 'setSafetyLevel', property: 'safetylevel', objectType: 'requirement' }

  it('DENIES a non-Safety engineer', () => {
    const roles = resolveActorRoles({ userId: 'eng', email: 'eng@x.com' }, { safety: ['safety@x.com'] })
    const rule = decide(DEFAULT_GOVERNANCE_POLICY, safetyChange, roles)
    expect(rule?.id).toBe('safety-owns-asil')
    expect(denialMessage(rule!, safetyChange, roles)).toContain('safety')
  })

  it('ALLOWS a Safety user (and an admin)', () => {
    const safety = resolveActorRoles({ userId: 'sf', email: 'safety@x.com' }, { safety: ['safety@x.com'] })
    expect(decide(DEFAULT_GOVERNANCE_POLICY, safetyChange, safety)).toBeUndefined()
    const admin = resolveActorRoles({ userId: 'ad', email: 'admin@x.com' }, { admin: ['admin@x.com'] })
    expect(decide(DEFAULT_GOVERNANCE_POLICY, safetyChange, admin)).toBeUndefined()
  })

  it('does not constrain other properties (open by default)', () => {
    const roles = resolveActorRoles({ userId: 'eng' }, {})
    expect(canRead(DEFAULT_GOVERNANCE_POLICY, { property: 'name' }, roles)).toBe(true)
    expect(decide(DEFAULT_GOVERNANCE_POLICY, { action: 'renameSymbol' }, roles)).toBeUndefined()
  })

  it('locks an operation when allowRoles is empty', () => {
    const frozen = definePolicy([{ id: 'frozen', action: 'deleteSymbol', allowRoles: [] }])
    expect(decide(frozen, { action: 'deleteSymbol' }, ['admin'])?.id).toBe('frozen')
  })
})

describe('provenance from .sylang/audit.jsonl', () => {
  const rec = (over: Partial<AuditRecord>): AuditRecord => ({
    timestamp: '2026-01-01T00:00:00.000Z',
    action: 'setSafetyLevel',
    actor: 'safety@x.com',
    params: {},
    files: ['ctrl.blk'],
    diff: [{ fileUri: 'ctrl.blk', removed: [{ line: 5, text: 'safetylevel ASIL-B' }], added: [{ line: 5, text: 'safetylevel ASIL-D' }] }],
    effects: [{ kind: 'needs-review', target: 'tests.tst:T1', message: 'T1 needs review' }],
    ...over,
  })

  it('parses well-formed lines and skips blanks / malformed ones', () => {
    const raw = [
      JSON.stringify(rec({ reason: 'HARA-1' })),
      '',
      'not json',
      JSON.stringify(rec({ timestamp: '2026-02-02T00:00:00.000Z', reason: 'HARA-2' })),
      JSON.stringify({ not: 'an audit record' }),
    ].join('\n')
    const records = parseAuditLog(raw)
    expect(records).toHaveLength(2)
  })

  it('every change is attributable to an actor + reason', () => {
    const summary = summarizeChange(rec({ reason: 'raise per HARA-42' }))
    expect(summary).toMatchObject({ actor: 'safety@x.com', reason: 'raise per HARA-42', action: 'setSafetyLevel' })
    expect(summary.added).toBe(1)
    expect(summary.removed).toBe(1)
    expect(summary.effects).toContain('T1 needs review')
  })

  it('returns changes newest-first', () => {
    const raw = [
      JSON.stringify(rec({ timestamp: '2026-01-01T00:00:00.000Z', reason: 'old' })),
      JSON.stringify(rec({ timestamp: '2026-03-03T00:00:00.000Z', reason: 'new' })),
    ].join('\n')
    expect(provenance(raw).map((c) => c.reason)).toEqual(['new', 'old'])
  })
})

describe('as-of snapshot reconstruction', () => {
  it('isSylangFile recognises model extensions only', () => {
    expect(isSylangFile('a/b.req')).toBe(true)
    expect(isSylangFile('x.BLK')).toBe(true)
    expect(isSylangFile('readme.md')).toBe(false)
  })

  it('snapshotFromParsed is deterministic + sorted', () => {
    const snap = snapshotFromParsed([
      { path: 'b.req', hash: 'h', mtime: 0, symbols: [], edges: [] },
      { path: 'a.req', hash: 'h', mtime: 0, symbols: [], edges: [] },
    ])
    expect(snap.files.map((f) => f.path)).toEqual(['a.req', 'b.req'])
  })

  it('reconstructs a model as-of a ref via a GitProvider', async () => {
    const filesAtRef: Record<string, string> = {
      'model/reqs.req': [
        'hdef requirementset R',
        '  def requirement REQ_A',
        '    safetylevel ASIL-D',
        '',
      ].join('\n'),
      'README.md': '# ignored',
    }
    const git: GitProvider = {
      resolveRef: async (r) => (r === 'R1.0' ? 'deadbeefcafe' : r),
      listFiles: async () => Object.keys(filesAtRef),
      readFileAtRef: async (_ref, p) => filesAtRef[p] ?? null,
    }
    const { commit, snapshot } = await buildAsOfSnapshot(git, 'R1.0')
    expect(commit).toBe('deadbeefcafe')
    // Only the Sylang file is indexed (README.md ignored).
    expect(snapshot.files.map((f) => f.path)).toEqual(['model/reqs.req'])
    const reqA = snapshot.symbols.find((s) => s.id === 'REQ_A')
    expect(reqA?.props.safetylevel).toEqual(['ASIL-D'])
  })
})
