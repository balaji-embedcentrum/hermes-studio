/**
 * GET /api/sylang/model-asof?workspacePath=userId/owner/repo[/...]&ref=<tag|sha|branch>
 *
 * Time-travel (Sprint 12–13, Part B): reconstruct the Sylang model as-of a git
 * ref and return a summary of it, so the UI can "view the model as-of release R".
 *
 * Reconstruction reads the model files at the commit and re-indexes them with the
 * same engine the live store uses (so as-of results match live results). This
 * requires file-content-at-ref, which the git CLI provides in *local mode* (repo
 * checked out under HERMES_WORKSPACE_DIR). In *remote/cloud mode* the repo lives
 * behind the hermes-adapter git proxy, which does not expose file-content-at-ref;
 * we report `supported: false` rather than returning a wrong snapshot. (Adding
 * that capability is a hermes-adapter change, intentionally out of scope here.)
 */
import os from 'node:os'
import path from 'node:path'
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { getAuthUser } from '../../../server/supabase-auth'
import { getAgentConfig } from '../../../server/gateway-capabilities'
import { buildAsOfSnapshot } from '../../../sylang/governance'
import { CliGitProvider } from '../../../sylang/governance/git-cli'

const WORKSPACE_ROOT = (
  process.env.HERMES_WORKSPACE_DIR || path.join(os.homedir(), '.hermes')
).trim()

/** First three segments identify the repo: userId/githubLogin/repo. */
function workspacePrefixOf(input: string): string | null {
  const parts = input.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length < 3) return null
  return `${parts[0]}/${parts[1]}/${parts[2]}`
}

export const Route = createFileRoute('/api/sylang/model-asof')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const authUser = await getAuthUser(request).catch(() => null)
        if (!authUser) return json({ ok: false, error: 'Unauthorized' }, { status: 401 })

        const url = new URL(request.url)
        const workspacePath = (url.searchParams.get('workspacePath') ?? '').trim()
        const ref = (url.searchParams.get('ref') ?? '').trim()
        if (!workspacePath || !ref) {
          return json({ ok: false, error: 'workspacePath and ref are required' }, { status: 400 })
        }

        const prefix = workspacePrefixOf(workspacePath)
        if (!prefix) {
          return json({ ok: false, error: 'workspacePath must be userId/owner/repo[/...]' }, { status: 400 })
        }
        // Ownership check — never reconstruct another user's workspace.
        if (!prefix.startsWith(`${authUser.userId}/`)) {
          return json({ ok: false, error: 'Access denied' }, { status: 403 })
        }

        const agentConfig = await getAgentConfig(authUser.userId).catch(() => null)
        if (agentConfig?.url) {
          // Remote/cloud mode — adapter has no file-content-at-ref endpoint.
          return json({
            ok: true,
            supported: false,
            ref,
            reason:
              'As-of reconstruction needs file-content-at-ref, not exposed by the remote adapter. Available in local mode.',
          })
        }

        const git = new CliGitProvider(path.join(WORKSPACE_ROOT, prefix))
        if (!(await git.isRepo())) {
          return json({ ok: true, supported: false, ref, reason: 'Workspace is not a git repository.' })
        }

        try {
          const { commit, snapshot } = await buildAsOfSnapshot(git, ref)
          // Summarise — the full snapshot can be large; the selector needs counts
          // plus a lightweight per-symbol view (id/kind/name/safetylevel).
          const byKind: Record<string, number> = {}
          for (const s of snapshot.symbols) byKind[s.kind] = (byKind[s.kind] ?? 0) + 1
          const symbols = snapshot.symbols.map((s) => ({
            id: s.id,
            kind: s.kind,
            name: s.name,
            file: s.file,
            safetylevel: (s.props as Record<string, unknown>).safetylevel ?? null,
          }))
          return json({
            ok: true,
            supported: true,
            ref,
            commit,
            counts: { files: snapshot.files.length, symbols: snapshot.symbols.length, edges: snapshot.edges.length, byKind },
            files: snapshot.files.map((f) => f.path),
            symbols,
          })
        } catch (err) {
          return json(
            { ok: false, error: `Could not reconstruct model as-of '${ref}': ${err instanceof Error ? err.message : String(err)}` },
            { status: 400 },
          )
        }
      },
    },
  },
})
