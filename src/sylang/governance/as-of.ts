/**
 * Time-travel — reconstruct the model *as-of* any git commit/tag (Sprint 12–13,
 * Part B). Mirrors `@sylang/index`'s `asof.ts` (canonical source in sylang-core),
 * vendored until `@sylang/index` is published, and wired to the studio's vendored
 * store types + `@sylang/core` parser.
 *
 * The git repo is the source of truth, so "view the model as-of release R2.1" is
 * answered by reading the Sylang files at that commit and indexing them into a
 * {@link StoreSnapshot} — without touching the working tree. Git access is
 * abstracted behind {@link GitProvider} so the same builder works over a local
 * git CLI or the remote hermes-adapter git proxy.
 */

import { SylangSymbolManagerCore } from '@sylang/core'
import type { FileOps, ISylangLogger } from '@sylang/core'
import { LogLevel } from '@sylang/core'
import { parsedFileFromDocument } from '../store/extract'
import type { ParsedFile, StoreSnapshot } from '../store/adapter'

/** Minimal git access needed to read the model at a point in history. */
export interface GitProvider {
  /** Resolve a ref (branch / tag / sha-ish) to a full commit sha. */
  resolveRef(ref: string): Promise<string>
  /** List the Sylang model file paths to reconstruct at `ref`. */
  listFiles(ref: string): Promise<string[]>
  /** Read one file's content at `ref`; reject/return null when absent there. */
  readFileAtRef(ref: string, path: string): Promise<string | null>
}

/** Parse a `{ path → content }` map into {@link ParsedFile}s. */
export type WorkspaceParser = (
  files: ReadonlyMap<string, string>,
) => Promise<ParsedFile[]>

/** A model snapshot reconstructed at a specific commit. */
export interface AsOfSnapshot {
  ref: string
  commit: string
  snapshot: StoreSnapshot
}

/** File extensions the engine treats as Sylang model sources. */
export const SYLANG_EXTENSIONS = [
  'ple', 'fml', 'vml', 'vcf', 'fun', 'req', 'tst', 'blk', 'spr', 'agt',
  'ucd', 'seq', 'flr', 'itm', 'haz', 'sgl', 'sam', 'fta', 'smd', 'ifc',
  'cad', 'fem', 'spec', 'dash',
] as const

const SYLANG_EXT_SET = new Set<string>(SYLANG_EXTENSIONS)

/** True when `path` is a Sylang model file (by extension). */
export function isSylangFile(path: string): boolean {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return false
  return SYLANG_EXT_SET.has(path.slice(dot + 1).toLowerCase())
}

/** Flatten {@link ParsedFile}s into the deterministic {@link StoreSnapshot} shape. */
export function snapshotFromParsed(parsed: ParsedFile[]): StoreSnapshot {
  const byPath = [...parsed].sort((a, b) => a.path.localeCompare(b.path))
  return {
    files: byPath.map((p) => ({ path: p.path, hash: p.hash, mtime: p.mtime })),
    symbols: byPath.flatMap((p) => p.symbols),
    edges: byPath.flatMap((p) => p.edges),
  }
}

/** A logger that swallows everything (the parser is noisy by default). */
const silentLogger: ISylangLogger = {
  l1() {}, l2() {}, l3() {}, debug() {}, info() {}, warn() {}, error() {},
  show() {}, hide() {}, clear() {}, refreshLogLevel() {}, dispose() {},
  getCurrentLogLevel: () => LogLevel.QUIET,
}

/**
 * Parse an in-memory `{ path → content }` snapshot with the real `@sylang/core`
 * engine and extract {@link ParsedFile}s — the same extraction the live store
 * uses, so as-of results match live results. mtime is forced to 0 because a
 * historical snapshot is defined purely by content at the commit.
 */
export const coreParseWorkspace: WorkspaceParser = async (
  files: ReadonlyMap<string, string>,
): Promise<ParsedFile[]> => {
  const fileOps: FileOps = {
    async readFile(p: string): Promise<string> {
      const c = files.get(p)
      if (c === undefined) throw new Error(`no such file in snapshot: ${p}`)
      return c
    },
    async readDirectory(): Promise<string[]> {
      return []
    },
    async fileExists(p: string): Promise<boolean> {
      return files.has(p)
    },
    async findFiles(): Promise<string[]> {
      return [...files.keys()]
    },
  }

  const manager = new SylangSymbolManagerCore(silentLogger, fileOps)
  await manager.initializeWorkspace('/')

  const parsed: ParsedFile[] = []
  for (const [path, content] of files) {
    const doc = manager.getDocumentSymbols(path)
    if (!doc) continue
    parsed.push(parsedFileFromDocument(doc, content, 0))
  }
  return parsed
}

/**
 * Reconstruct the model as-of `ref`. Reads every Sylang file the provider lists
 * at that commit, parses them, and returns the resulting {@link StoreSnapshot}.
 * Files absent at the ref are skipped. Independent of the working tree.
 */
export async function buildAsOfSnapshot(
  git: GitProvider,
  ref: string,
  parse: WorkspaceParser = coreParseWorkspace,
): Promise<AsOfSnapshot> {
  const commit = await git.resolveRef(ref)
  const paths = (await git.listFiles(commit)).filter(isSylangFile)

  const files = new Map<string, string>()
  for (const path of paths) {
    const content = await git.readFileAtRef(commit, path)
    if (content !== null) files.set(path, content)
  }

  const parsed = await parse(files)
  return { ref, commit, snapshot: snapshotFromParsed(parsed) }
}
