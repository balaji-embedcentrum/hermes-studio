/**
 * Postgres adapter contract tests — the SAME acceptance criteria proven for the
 * SQLite adapter in @sylang/index, run against a live Postgres/Supabase.
 *
 * GUARDED: skipped unless SYLANG_STORE_TEST_URL + SYLANG_STORE_TEST_KEY (a
 * service-role key) point at a database with `migration.sql` applied. CI without
 * those env vars skips this block; the always-on extract.test.ts still proves
 * the shared edge/symbol extraction. To run:
 *
 *   psql "$DATABASE_URL" -f src/sylang/store/migration.sql
 *   SYLANG_STORE_TEST_URL=... SYLANG_STORE_TEST_KEY=... pnpm test
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {  createClient } from '@supabase/supabase-js'
import { PostgresStorageAdapter } from './postgres-adapter'
import { contentHash } from './extract'
import type {SupabaseClient} from '@supabase/supabase-js';
import type { IndexedEdge, ParsedFile } from './adapter'

const URL = process.env.SYLANG_STORE_TEST_URL
const KEY = process.env.SYLANG_STORE_TEST_KEY
const TEST_USER = process.env.SYLANG_STORE_TEST_USER ?? '00000000-0000-0000-0000-000000000000'

function file(
  path: string,
  ids: Array<string>,
  edges: Array<IndexedEdge> = [],
  seed = path,
): ParsedFile {
  return {
    path,
    hash: contentHash(seed),
    mtime: 1,
    symbols: ids.map((id) => ({
      id,
      file: path,
      kind: 'requirement',
      name: id,
      line: 1,
      props: {},
      body: `${id} alpha beta`,
    })),
    edges,
  }
}

function chain(n: number): Array<ParsedFile> {
  const out: Array<ParsedFile> = []
  for (let i = 0; i < n; i++) {
    const id = `C${i}`
    const edges: Array<IndexedEdge> =
      i > 0 ? [{ src: id, rel: 'derivedfrom', dst: `C${i - 1}`, srcFile: `${id}.req`, line: 1 }] : []
    out.push(file(`${id}.req`, [id], edges))
  }
  return out
}

describe.skipIf(!URL || !KEY)('PostgresStorageAdapter (live)', () => {
  let db: SupabaseClient
  let store: PostgresStorageAdapter
  // unique workspace per run so concurrent/repeat runs don't collide
  const workspace = `${TEST_USER}/test/idx-${contentHash(String(URL))}-${Date.now()}`

  beforeAll(() => {
    db = createClient(URL!, KEY!, { auth: { persistSession: false } })
    store = new PostgresStorageAdapter(db, { userId: TEST_USER, workspace })
  })

  afterAll(async () => {
    const snap = await store.snapshot()
    for (const f of snap.files) await store.removeFile(f.path)
  })

  it('reindex is hash-keyed: editing one file writes only that file', async () => {
    const a = file('a.req', ['A'], [], 'a-v1')
    const b = file('b.req', ['B'], [], 'b-v1')
    await store.reindexFile(a)
    await store.reindexFile(b)
    expect((await store.reindexFile(a)).changed).toBe(false)
    const before = (await store.stats()).writes
    await store.reindexFile(file('b.req', ['B', 'B2'], [], 'b-v2'))
    const r = await store.reindexFile(a)
    expect(r.changed).toBe(false)
    expect((await store.stats()).writes).toBe(before + 1)
    expect(await store.getSymbol('B2')).toBeTruthy()
  })

  it('full-text search returns hits', async () => {
    await store.reindexFile(file('brake.req', ['REQ_BRAKE'], [], 'brake'))
    const hits = await store.search('alpha')
    expect(hits.length).toBeGreaterThan(0)
  })

  it('impact() matches a brute-force transitive scan', async () => {
    const files = chain(12)
    for (const f of files) await store.reindexFile(f)
    const allEdges = files.flatMap((f) => f.edges)
    const brute = new Set<string>()
    const q = ['C0']
    while (q.length) {
      const cur = q.shift()!
      for (const e of allEdges) if (e.dst === cur && !brute.has(e.src)) { brute.add(e.src); q.push(e.src) }
    }
    expect(new Set(await store.impact('C0', 100))).toEqual(brute)
  })

  it('snapshot is stable across reindex order', async () => {
    const snap = await store.snapshot()
    expect(snap.symbols.length).toBeGreaterThan(0)
    // re-applying identical files leaves the snapshot unchanged
    for (const f of chain(12)) await store.reindexFile(f)
    expect(await store.snapshot()).toEqual(snap)
  })
})
