/**
 * ProvenanceView — governance, provenance & time-travel inline view (Sprint 12–13).
 *
 * Two sections, both reading the same workspace as the other inline views:
 *   1. Provenance — the change history from the git-tracked `.sylang/audit.jsonl`
 *      (who / why / how many lines changed, per governed action). Newest first.
 *   2. Time-travel — "view the model as-of release": pick a ref (tag / branch /
 *      sha) and reconstruct the model at that commit (GET /api/sylang/model-asof).
 *
 * Pure React (no iframe / global CSS), themed with the host's `--theme-*` vars,
 * matching CoverageView/TraceabilityView.
 */
import { useEffect, useState } from 'react'

interface ChangeSummary {
  timestamp: string
  action: string
  actor: string
  reason: string
  files: string[]
  added: number
  removed: number
  effects: string[]
}

interface AsOfResult {
  ok: boolean
  supported?: boolean
  ref?: string
  commit?: string
  reason?: string
  error?: string
  counts?: { files: number; symbols: number; edges: number; byKind: Record<string, number> }
  symbols?: Array<{ id: string; kind: string; name: string; file: string; safetylevel: unknown }>
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

export function ProvenanceView({ workspace }: { workspace: string }) {
  const [changes, setChanges] = useState<ChangeSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Time-travel state.
  const [ref, setRef] = useState('')
  const [asOf, setAsOf] = useState<AsOfResult | null>(null)
  const [asOfLoading, setAsOfLoading] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    fetch(`/api/sylang/audit?workspacePath=${encodeURIComponent(workspace)}`)
      .then((r) => r.json())
      .then((d: { ok?: boolean; changes?: ChangeSummary[]; error?: string }) => {
        if (cancelled) return
        if (d.ok && d.changes) setChanges(d.changes)
        else setError(d.error ?? 'Failed to load provenance')
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [workspace])

  const viewAsOf = () => {
    const r = ref.trim()
    if (!r) return
    setAsOfLoading(true)
    setAsOf(null)
    fetch(`/api/sylang/model-asof?workspacePath=${encodeURIComponent(workspace)}&ref=${encodeURIComponent(r)}`)
      .then((res) => res.json())
      .then((d: AsOfResult) => setAsOf(d))
      .catch((e) => setAsOf({ ok: false, error: e instanceof Error ? e.message : String(e) }))
      .finally(() => setAsOfLoading(false))
  }

  return (
    <div className="h-full overflow-auto px-6 py-6" style={{ color: 'var(--theme-text)' }}>
      {/* ── Time-travel ─────────────────────────────────────────── */}
      <h2 className="text-sm font-semibold mb-2" style={{ color: 'var(--theme-text)' }}>
        View model as-of release
      </h2>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <input
          value={ref}
          onChange={(e) => setRef(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && viewAsOf()}
          placeholder="tag, branch or commit (e.g. R2.1)"
          className="rounded-md px-3 py-1.5 text-sm font-mono"
          style={{ background: 'var(--theme-card)', border: '1px solid var(--theme-border)', color: 'var(--theme-text)', minWidth: 280 }}
        />
        <button
          onClick={viewAsOf}
          disabled={asOfLoading || ref.trim().length === 0}
          className="rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50"
          style={{ background: 'var(--theme-accent)', color: '#fff' }}
        >
          {asOfLoading ? 'Reconstructing…' : 'View as-of'}
        </button>
      </div>

      {asOf && (
        <div className="rounded-xl px-4 py-3 mb-6 text-sm" style={{ background: 'var(--theme-card)', border: '1px solid var(--theme-border)' }}>
          {asOf.ok && asOf.supported && asOf.counts ? (
            <div>
              <div className="mb-1">
                Model as-of <span className="font-mono" style={{ color: 'var(--theme-accent)' }}>{asOf.ref}</span>
                {asOf.commit && <span style={{ color: 'var(--theme-muted)' }}> @ {asOf.commit.slice(0, 10)}</span>}
              </div>
              <div className="text-xs" style={{ color: 'var(--theme-muted)' }}>
                {asOf.counts.files} files · {asOf.counts.symbols} symbols · {asOf.counts.edges} edges
                {' — '}
                {Object.entries(asOf.counts.byKind).map(([k, n]) => `${n} ${k}`).join(', ')}
              </div>
            </div>
          ) : asOf.ok && asOf.supported === false ? (
            <div style={{ color: 'var(--theme-muted)' }}>{asOf.reason}</div>
          ) : (
            <div style={{ color: '#f87171' }}>{asOf.error ?? 'Could not reconstruct that release'}</div>
          )}
        </div>
      )}

      {/* ── Provenance ──────────────────────────────────────────── */}
      <h2 className="text-sm font-semibold mb-2" style={{ color: 'var(--theme-text)' }}>
        Change history (provenance)
      </h2>

      {loading ? (
        <div className="flex items-center gap-3 py-10" style={{ color: 'var(--theme-muted)' }}>
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-white/20 border-t-white/70" />
          Loading provenance…
        </div>
      ) : error ? (
        <div className="rounded-xl px-4 py-3 text-sm whitespace-pre-wrap" style={{ background: '#3f0f0f', color: '#f87171' }}>
          {error}
        </div>
      ) : changes.length === 0 ? (
        <div className="rounded-xl px-4 py-6 text-sm text-center" style={{ background: 'var(--theme-card)', border: '1px dashed var(--theme-border)', color: 'var(--theme-muted)' }}>
          No governed changes recorded yet. Every model edit made through an Action
          appends an attributable entry to <span className="font-mono">.sylang/audit.jsonl</span>.
        </div>
      ) : (
        <div className="rounded-xl overflow-x-auto" style={{ border: '1px solid var(--theme-border)' }}>
          <table className="w-full text-sm" style={{ minWidth: 880 }}>
            <thead>
              <tr style={{ background: 'var(--theme-card)' }}>
                {['When', 'Action', 'Actor', 'Reason', 'Files', '± Lines'].map((h) => (
                  <th key={h} className="px-4 py-2.5 text-xs font-semibold text-left" style={{ color: 'var(--theme-muted)' }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {changes.map((c, i) => (
                <tr key={`${c.timestamp}-${i}`} style={{ borderTop: '1px solid var(--theme-border)' }}>
                  <td className="px-4 py-2 text-xs whitespace-nowrap" style={{ color: 'var(--theme-muted)' }}>
                    {formatTimestamp(c.timestamp)}
                  </td>
                  <td className="px-4 py-2">
                    <span className="text-xs px-2 py-0.5 rounded font-mono" style={{ background: 'var(--theme-card2)', color: 'var(--theme-accent)' }}>
                      {c.action}
                    </span>
                  </td>
                  <td className="px-4 py-2 text-xs">{c.actor}</td>
                  <td className="px-4 py-2 text-xs" style={{ color: c.reason ? 'var(--theme-text)' : 'var(--theme-muted)' }}>
                    {c.reason || '—'}
                  </td>
                  <td className="px-4 py-2 text-xs font-mono" style={{ color: 'var(--theme-muted)' }}>
                    {c.files.join(', ')}
                  </td>
                  <td className="px-4 py-2 text-xs whitespace-nowrap tabular-nums">
                    <span style={{ color: '#10b981' }}>+{c.added}</span>{' '}
                    <span style={{ color: '#ef4444' }}>-{c.removed}</span>
                    {c.effects.length > 0 && (
                      <span title={c.effects.join('\n')} style={{ color: '#f59e0b' }}> ⚑{c.effects.length}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default ProvenanceView
