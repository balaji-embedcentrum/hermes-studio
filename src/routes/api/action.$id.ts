/**
 * POST /api/action/:id
 *
 * The single governed door for model mutations from any surface (web UI, agent).
 * Validates auth + workspace ownership, resolves the user's workspace symbol
 * manager (with the Sprint-1 reverse-edge graph), then runs the requested
 * @sylang/actions Action: precondition → atomic apply → side-effects → reindex →
 * one audit record in .sylang/audit.jsonl. Model files are NEVER written here
 * directly — every change flows through runAction().
 *
 * Body: { workspacePath: string, params?: Record<string, unknown>, reason?: string }
 */
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { getAuthUser } from '../../server/supabase-auth'
import { getAgentConfig } from '../../server/gateway-capabilities'
import { requireJsonContentType } from '../../server/rate-limit'
import {
  getWorkspaceManager,
  updateCachedDocument,
} from '../../sylang/symbolManager/workspaceSymbolCache'
import { getAction, runAction, type ActionContext } from '@sylang/actions'

export const Route = createFileRoute('/api/action/$id')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const csrf = requireJsonContentType(request)
        if (csrf) return csrf

        const authUser = await getAuthUser(request).catch(() => null)
        if (!authUser) return json({ ok: false, error: 'Unauthorized' }, { status: 401 })

        const action = getAction(params.id)
        if (!action) {
          return json({ ok: false, error: `Unknown action '${params.id}'` }, { status: 404 })
        }

        let body: { workspacePath?: string; params?: Record<string, unknown>; reason?: string }
        try {
          body = (await request.json()) as typeof body
        } catch {
          return json({ ok: false, error: 'Invalid JSON body' }, { status: 400 })
        }

        const workspacePath = (body.workspacePath ?? '').trim()
        if (!workspacePath) return json({ ok: false, error: 'workspacePath required' }, { status: 400 })

        // Privacy: the workspace path must belong to the requesting user.
        const pathUserId = workspacePath.replace(/\\/g, '/').split('/').filter(Boolean)[0]
        if (pathUserId && pathUserId !== authUser.userId) {
          return json(
            { ok: false, error: 'Access denied — workspace belongs to another user' },
            { status: 403 },
          )
        }

        const agentConfig = await getAgentConfig(authUser.userId).catch(() => null)
        const manager = await getWorkspaceManager(workspacePath, {
          url: agentConfig?.url ?? null,
          apiKey: agentConfig?.apiKey,
        })
        if (!manager) return json({ ok: false, error: 'Workspace not found' }, { status: 404 })

        const ctx: ActionContext = {
          symbolManager: manager,
          fileOps: manager.getFileOps(),
          params: body.params ?? {},
          actor: authUser.userId,
          workspaceRoot: manager.actionWorkspaceRoot,
          reason: body.reason,
        }

        const result = await runAction(action, ctx)

        // Keep the shared symbol cache + persistent store in lockstep with the
        // files the action changed (mirrors the /api/files write path).
        if (result.ok) {
          for (const edit of result.edits) {
            await updateCachedDocument(workspacePath, edit.fileUri, edit.newText).catch(() => {})
          }
        }

        return json(result, { status: result.ok ? 200 : 422 })
      },
    },
  },
})
