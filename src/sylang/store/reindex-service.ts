/**
 * Store-backed incremental reindex service.
 *
 * Wires the Sylang graph store ({@link PostgresStorageAdapter}) into the live
 * data flow: when the agent writes a file (the `write_file` SSE frame) or the
 * editor saves one, we reindex ONLY that file into the store instead of the old
 * 10-minute TTL full rebuild.
 *
 * Safety: everything here is BEST-EFFORT and gated behind `SYLANG_STORE_ENABLED`.
 * If the flag is off (default) or the store env / migration isn't present, all
 * entry points no-op and the existing cache behaviour is unchanged. Errors are
 * swallowed with a warning so a store hiccup never breaks an agent run or save.
 */
import { SylangSymbolManagerCore } from '@sylang/core'
import { PostgresStorageAdapter  } from './postgres-adapter'
import { parsedFileFromDocument } from './extract'
import type {StoreContext} from './postgres-adapter';
import type { DocumentSymbols, FileOps, ISylangLogger } from '@sylang/core'
import { getSupabaseServer } from '@/lib/supabase'

// Kept local (not imported from workspaceSymbolCache) to avoid an import cycle:
// workspaceSymbolCache imports this module's reindexSingleFile.
const SYLANG_EXTS = new Set([
  '.req', '.agt', '.blk', '.fml', '.fun', '.haz',
  '.ifc', '.itm', '.ple', '.sam', '.seq', '.sgl',
  '.smd', '.spec', '.spr', '.tst', '.ucd', '.vcf', '.vml', '.fta', '.flr', '.dash',
])
function isSylangFile(filePath: string): boolean {
  const dot = filePath.lastIndexOf('.')
  return dot >= 0 && SYLANG_EXTS.has(filePath.slice(dot).toLowerCase())
}

/** Master switch — the store stays dormant until explicitly enabled. */
export function isStoreEnabled(): boolean {
  const flag = (process.env.SYLANG_STORE_ENABLED ?? '').toLowerCase()
  return (flag === '1' || flag === 'true') && !!process.env.SUPABASE_URL && !!process.env.SUPABASE_SERVICE_KEY
}

/** Build a Postgres-backed store adapter for a given user + workspace. */
export function getStore(ctx: StoreContext): PostgresStorageAdapter {
  return new PostgresStorageAdapter(getSupabaseServer(), ctx)
}

// ── single-file standalone parse (no workspace init) ─────────────────────────

const quietLogger: ISylangLogger = {
  l1: () => {}, l2: () => {}, l3: () => {},
  debug: () => {}, info: () => {}, warn: () => {}, error: () => {},
  show: () => {}, hide: () => {}, clear: () => {},
  refreshLogLevel: () => {},
  getCurrentLogLevel: () => 0,
  dispose: () => {},
}

class SingleFileOps implements FileOps {
  constructor(private readonly uri: string, private readonly content: string) {}
  async readFile(p: string): Promise<string> {
    if (p === this.uri) return this.content
    throw new Error(`SingleFileOps: unexpected read ${p}`)
  }
  async readDirectory(): Promise<Array<string>> { return [] }
  async fileExists(p: string): Promise<boolean> { return p === this.uri }
  async findFiles(): Promise<Array<string>> { return [this.uri] }
}

/** Parse one file's content in isolation and return its DocumentSymbols. */
async function parseOne(uri: string, content: string): Promise<DocumentSymbols | undefined> {
  const mgr = new SylangSymbolManagerCore(quietLogger, new SingleFileOps(uri, content))
  await mgr.addDocument(uri)
  return mgr.getDocumentSymbols(uri)
}

// ── public entry points ──────────────────────────────────────────────────────

/**
 * Reindex a single file into the store. No-op when the store is disabled or the
 * file isn't a Sylang file. Best-effort: returns false on any failure.
 */
export async function reindexSingleFile(
  ctx: StoreContext,
  filePath: string,
  content: string,
): Promise<boolean> {
  if (!isStoreEnabled() || !isSylangFile(filePath)) return false
  try {
    const doc = await parseOne(filePath, content)
    if (!doc) return false
    const store = getStore(ctx)
    const r = await store.reindexFile(parsedFileFromDocument(doc, content))
    if (r.changed) {
      console.info(`[SylangStore] reindexed ${filePath} (${r.symbols} symbols, ${r.edges} edges)`)
    }
    return true
  } catch (e) {
    console.warn(`[SylangStore] reindexSingleFile failed for ${filePath}:`, e)
    return false
  }
}

/** Remove a single file from the store. Best-effort. */
export async function removeSingleFile(ctx: StoreContext, filePath: string): Promise<boolean> {
  if (!isStoreEnabled() || !isSylangFile(filePath)) return false
  try {
    await getStore(ctx).removeFile(filePath)
    return true
  } catch (e) {
    console.warn(`[SylangStore] removeSingleFile failed for ${filePath}:`, e)
    return false
  }
}

/** Best-effort extraction of `{ path, content }` from a file-mutating tool's args. */
function readWriteArgs(args: unknown): { path?: string; content?: string } {
  if (!args || typeof args !== 'object') return {}
  const a = args as Record<string, unknown>
  const path =
    (typeof a.path === 'string' && a.path) ||
    (typeof a.file_path === 'string' && a.file_path) ||
    (typeof a.filename === 'string' && a.filename) ||
    (typeof a.file === 'string' && a.file) ||
    undefined
  const content =
    (typeof a.content === 'string' && a.content) ||
    (typeof a.text === 'string' && a.text) ||
    undefined
  return { path: path || undefined, content: content || undefined }
}

/**
 * Hook for the `write_file`/`patch` SSE frame in send-stream.ts. Incrementally
 * reindexes the written file when the tool carried its full content (write_file).
 * `patch` frames (which carry a diff, not full content) are left to the next
 * full sync. Always safe to call; no-ops when the store is disabled.
 */
export async function reindexFromToolFrame(
  userId: string | undefined,
  workspace: string | undefined,
  toolName: string,
  toolArgs: unknown,
): Promise<void> {
  if (!isStoreEnabled() || !userId || !workspace) return
  const { path, content } = readWriteArgs(toolArgs)
  if (!path || content === undefined) return
  // Tool paths are workspace-relative; store the workspace-qualified path so it
  // matches the keys used elsewhere ("{userId}/{login}/{repo}/...").
  const qualified = path.startsWith(workspace) ? path : `${workspace}/${path}`.replace(/\/+/g, '/')
  await reindexSingleFile({ userId, workspace }, qualified, content)
}
