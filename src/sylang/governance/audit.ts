/**
 * Provenance — reading the git-tracked audit trail (Sprint 12–13, Part B).
 *
 * Every governed model mutation appends one JSON line to `.sylang/audit.jsonl`
 * (who / when / why / diff). Because the log lives in the git repo, provenance
 * survives in the repo itself — there is no external-only store. This module
 * parses that log and summarises it for the provenance UI.
 *
 * The {@link AuditRecord} shape MIRRORS `@sylang/actions`'s `AuditRecord` (canonical
 * source: sylang-core packages/actions/src/types.ts). Vendored until
 * `@sylang/actions` is published; keep in sync.
 */

/** Path of the audit log relative to the repo root. */
export const AUDIT_PATH = '.sylang/audit.jsonl'

/** A single changed line, with its 1-based line number. */
export interface DiffLine {
  line: number
  text: string
}

/** A compact line-level diff of one file. */
export interface FileDiff {
  fileUri: string
  removed: DiffLine[]
  added: DiffLine[]
}

/** A propagating consequence recorded alongside an action. */
export interface AuditEffect {
  kind: 'needs-review' | 'notify' | 'cascade-delete' | 'info'
  target: string
  message: string
}

/** One line of `.sylang/audit.jsonl`: who / when / why / what changed. */
export interface AuditRecord {
  timestamp: string
  action: string
  actor: string
  reason?: string
  params: Record<string, unknown>
  files: string[]
  diff: FileDiff[]
  effects: AuditEffect[]
}

/** Loosely validate a parsed object as an {@link AuditRecord}. */
function isAuditRecord(value: unknown): value is AuditRecord {
  if (typeof value !== 'object' || value === null) return false
  const r = value as Record<string, unknown>
  return (
    typeof r.timestamp === 'string' &&
    typeof r.action === 'string' &&
    typeof r.actor === 'string'
  )
}

/**
 * Parse the raw contents of `.sylang/audit.jsonl` into records. Tolerant of
 * blank lines and (skips) malformed lines so a single bad entry never blanks the
 * whole provenance view. Records are returned in file order (oldest first).
 */
export function parseAuditLog(raw: string): AuditRecord[] {
  const records: AuditRecord[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (isAuditRecord(parsed)) records.push(parsed)
    } catch {
      // Skip a malformed line rather than failing the whole log.
    }
  }
  return records
}

/** A one-line, human-readable summary of a change for the provenance list. */
export interface ChangeSummary {
  timestamp: string
  action: string
  actor: string
  reason: string
  files: string[]
  /** Total lines added across all files. */
  added: number
  /** Total lines removed across all files. */
  removed: number
  /** Side-effects that fired (e.g. tests flagged needs-review). */
  effects: string[]
}

/** Summarise one record — who/why/what — for display. */
export function summarizeChange(record: AuditRecord): ChangeSummary {
  let added = 0
  let removed = 0
  for (const d of record.diff ?? []) {
    added += d.added?.length ?? 0
    removed += d.removed?.length ?? 0
  }
  return {
    timestamp: record.timestamp,
    action: record.action,
    actor: record.actor,
    reason: record.reason ?? '',
    files: record.files ?? [],
    added,
    removed,
    effects: (record.effects ?? []).map((e) => e.message),
  }
}

/**
 * The full provenance of a workspace: every change, newest first, each
 * attributable to an actor and (when supplied) a reason.
 */
export function provenance(raw: string): ChangeSummary[] {
  return parseAuditLog(raw)
    .map(summarizeChange)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
}
