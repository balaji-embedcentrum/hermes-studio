/**
 * GET /api/sylang/audit?workspacePath=userId/owner/repo[/...]
 *
 * Provenance (Sprint 12–13, Part B): returns the change history of a workspace,
 * read from the git-tracked `.sylang/audit.jsonl`. Each entry is attributable to
 * an actor and (when supplied) a reason, with a compact per-file diff. Newest
 * first. Because the log lives in the repo, provenance survives in git — there is
 * no external-only store.
 */
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { getAuthUser } from '../../../server/supabase-auth'
import { getAgentConfig } from '../../../server/gateway-capabilities'
import { getWorkspaceManager } from '../../../sylang/symbolManager/workspaceSymbolCache'
import { AUDIT_PATH, provenance } from '../../../sylang/governance'

export const Route = createFileRoute('/api/sylang/audit')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const authUser = await getAuthUser(request).catch(() => null)
        if (!authUser) return json({ ok: false, error: 'Unauthorized' }, { status: 401 })

        const url = new URL(request.url)
        const workspacePath = (url.searchParams.get('workspacePath') ?? '').trim()
        if (!workspacePath) return json({ ok: true, changes: [] })

        const agentConfig = await getAgentConfig(authUser.userId).catch(() => null)
        const manager = await getWorkspaceManager(workspacePath, {
          url: agentConfig?.url ?? null,
          apiKey: agentConfig?.apiKey,
        })
        if (!manager) return json({ ok: true, changes: [] })

        // The audit log may not exist yet (no governed change has run) — that is
        // a normal empty-provenance state, not an error.
        let raw = ''
        try {
          raw = await manager.readRepoFile(AUDIT_PATH)
        } catch {
          return json({ ok: true, changes: [] })
        }

        return json({ ok: true, changes: provenance(raw) })
      },
    },
  },
})
