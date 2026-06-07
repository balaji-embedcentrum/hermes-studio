/**
 * POST /api/query
 *
 * Body: { workspace: string, plan?: OqlPlan, dash?: DashQueryLike }
 *
 * Runs an Ontology Query Language (OQL) query against the user's persistent
 * graph store and returns the matching objects. This is the agent-facing
 * retrieval surface — the SAME OQL engine (`runPlan`) that the dashboard widgets
 * use, so the two can never diverge.
 *
 * Accepts either a raw OQL `plan` (object-set algebra) or a `.dash`-style `dash`
 * query (sourcetype + where + correlate). Predicates are declarative and
 * JSON-serializable. Gated behind the store flag: returns 503 when the store is
 * disabled, mirroring the rest of the store wiring.
 */
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { getAuthUser } from '../../server/supabase-auth'
import { getQuerySource } from '../../sylang/query'
import { executeQuery, type QueryRequest } from '../../sylang/query/execute'

interface QueryBody extends QueryRequest {
  workspace?: string
}

export const Route = createFileRoute('/api/query')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authUser = await getAuthUser(request).catch(() => null)
        if (!authUser) {
          return json({ ok: false, error: 'Unauthorized' }, { status: 401 })
        }

        let body: QueryBody
        try {
          body = (await request.json()) as QueryBody
        } catch {
          return json(
            { ok: false, error: 'Invalid JSON body' },
            { status: 400 },
          )
        }

        if (!body.workspace) {
          return json(
            { ok: false, error: 'workspace is required' },
            { status: 400 },
          )
        }

        const source = getQuerySource({
          userId: authUser.userId,
          workspace: body.workspace,
        })
        if (!source) {
          return json(
            { ok: false, error: 'Sylang store is not enabled' },
            { status: 503 },
          )
        }

        try {
          const results = await executeQuery(
            { plan: body.plan, dash: body.dash },
            source,
          )
          return json({ ok: true, count: results.length, results })
        } catch (e) {
          return json(
            { ok: false, error: e instanceof Error ? e.message : String(e) },
            { status: 422 },
          )
        }
      },
    },
  },
})
