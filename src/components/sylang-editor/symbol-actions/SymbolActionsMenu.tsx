/**
 * SymbolActionsMenu — the UI door to governed model mutations.
 *
 * Renders the four Action buttons (rename / set safety level / add relation /
 * delete) by reading the machine-readable catalog from GET /api/actions and
 * generating a form from each action's param schema. Submitting POSTs to
 * /api/action/:id — it NEVER writes model files directly; every edit flows
 * through the Action framework (precondition → apply → side-effects → audit).
 *
 * Brand-agnostic: styled only with the shared --theme-* CSS variables.
 */
import { useEffect, useState } from 'react'

type ParamType = 'string' | 'number' | 'boolean' | 'enum'

interface ParamSpec {
  name: string
  type: ParamType
  required: boolean
  description?: string
  enumValues?: string[]
}

interface CatalogEntry {
  id: string
  description: string
  params: ParamSpec[]
}

interface Violation {
  code: string
  message: string
}

interface ActionResult {
  ok: boolean
  violations?: Violation[]
  changedFiles?: string[]
  error?: string
}

interface Props {
  /** "{userId}/{login}/{repo}/{...}" — the file/workspace path the action targets. */
  workspacePath: string
  /** Called after a successful mutation so the editor can re-read from disk. */
  onApplied?: () => void
}

const LABELS: Record<string, string> = {
  renameSymbol: 'Rename symbol',
  setSafetyLevel: 'Set safety level',
  addRelation: 'Add relation',
  deleteSymbol: 'Delete symbol',
}

export function SymbolActionsMenu({ workspacePath, onApplied }: Props) {
  const [open, setOpen] = useState(false)
  const [catalog, setCatalog] = useState<CatalogEntry[]>([])
  const [selectedId, setSelectedId] = useState<string>('')
  const [values, setValues] = useState<Record<string, string | boolean>>({})
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ActionResult | null>(null)

  useEffect(() => {
    if (!open || catalog.length > 0) return
    fetch('/api/actions')
      .then((r) => r.json())
      .then((d: { actions?: CatalogEntry[] }) => {
        const actions = d.actions ?? []
        setCatalog(actions)
        if (actions[0]) setSelectedId(actions[0].id)
      })
      .catch(() => setResult({ ok: false, error: 'Failed to load action catalog' }))
  }, [open, catalog.length])

  const selected = catalog.find((a) => a.id === selectedId)

  function setField(name: string, value: string | boolean) {
    setValues((prev) => ({ ...prev, [name]: value }))
  }

  function selectAction(id: string) {
    setSelectedId(id)
    setValues({})
    setResult(null)
  }

  async function submit() {
    if (!selected) return
    setBusy(true)
    setResult(null)
    // Coerce field values to their declared param types.
    const params: Record<string, unknown> = {}
    for (const spec of selected.params) {
      const raw = values[spec.name]
      if (raw === undefined || raw === '') continue
      if (spec.type === 'number') params[spec.name] = Number(raw)
      else if (spec.type === 'boolean') params[spec.name] = raw === true
      else params[spec.name] = raw
    }
    try {
      const res = await fetch(`/api/action/${encodeURIComponent(selected.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspacePath, params, reason: reason || undefined }),
      })
      const data = (await res.json()) as ActionResult
      setResult(data)
      if (data.ok) onApplied?.()
    } catch {
      setResult({ ok: false, error: 'Request failed' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="text-xs px-2 py-0.5 rounded font-medium hover:bg-white/10"
        style={{ color: 'var(--theme-accent)', border: '1px solid var(--theme-border)' }}
        title="Run a governed model action (rename, safety level, relation, delete)"
      >
        ⚡ Actions
      </button>

      {open && (
        <div
          className="absolute left-0 top-7 z-30 w-80 rounded-lg p-3 shadow-xl text-xs"
          style={{
            background: 'var(--theme-sidebar, #1b2436)',
            border: '1px solid var(--theme-border, rgba(255,255,255,0.1))',
            color: 'var(--theme-fg, #e5e7eb)',
          }}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="font-semibold">Model action</span>
            <button type="button" onClick={() => setOpen(false)} className="opacity-60 hover:opacity-100">✕</button>
          </div>

          <select
            value={selectedId}
            onChange={(e) => selectAction(e.target.value)}
            className="w-full mb-2 px-2 py-1 rounded bg-black/30"
            style={{ border: '1px solid var(--theme-border)' }}
          >
            {catalog.map((a) => (
              <option key={a.id} value={a.id}>{LABELS[a.id] ?? a.id}</option>
            ))}
          </select>

          {selected && (
            <p className="mb-2 opacity-70">{selected.description}</p>
          )}

          {selected?.params.map((spec) => (
            <label key={spec.name} className="block mb-2">
              <span className="block mb-0.5 opacity-80">
                {spec.name}{spec.required ? ' *' : ''}
              </span>
              {spec.type === 'enum' ? (
                <select
                  value={(values[spec.name] as string) ?? ''}
                  onChange={(e) => setField(spec.name, e.target.value)}
                  className="w-full px-2 py-1 rounded bg-black/30"
                  style={{ border: '1px solid var(--theme-border)' }}
                >
                  <option value="">—</option>
                  {(spec.enumValues ?? []).map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </select>
              ) : spec.type === 'boolean' ? (
                <input
                  type="checkbox"
                  checked={values[spec.name] === true}
                  onChange={(e) => setField(spec.name, e.target.checked)}
                />
              ) : (
                <input
                  type={spec.type === 'number' ? 'number' : 'text'}
                  value={(values[spec.name] as string) ?? ''}
                  onChange={(e) => setField(spec.name, e.target.value)}
                  placeholder={spec.description}
                  className="w-full px-2 py-1 rounded bg-black/30"
                  style={{ border: '1px solid var(--theme-border)' }}
                />
              )}
            </label>
          ))}

          <label className="block mb-2">
            <span className="block mb-0.5 opacity-80">reason (optional)</span>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="why this change (audited)"
              className="w-full px-2 py-1 rounded bg-black/30"
              style={{ border: '1px solid var(--theme-border)' }}
            />
          </label>

          <button
            type="button"
            disabled={busy || !selected}
            onClick={submit}
            className="w-full px-2 py-1 rounded font-medium disabled:opacity-50"
            style={{ background: 'var(--theme-accent)', color: '#0b0f17' }}
          >
            {busy ? 'Running…' : 'Run action'}
          </button>

          {result && (
            <div className="mt-2">
              {result.ok ? (
                <div style={{ color: 'var(--theme-success, #3fd17a)' }}>
                  ✓ Applied{result.changedFiles?.length ? ` — ${result.changedFiles.length} file(s) changed` : ''}
                </div>
              ) : (
                <div style={{ color: 'var(--theme-danger, #f87171)' }}>
                  {result.error
                    ? `✕ ${result.error}`
                    : (result.violations ?? []).map((v, i) => (
                        <div key={i}>✕ {v.message}</div>
                      ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
