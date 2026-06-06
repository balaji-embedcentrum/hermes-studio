/**
 * GET /api/actions
 *
 * Returns the machine-readable Action catalog (id, description, param schemas)
 * from @sylang/actions. Agents and the UI read this to discover which governed
 * mutations exist and how to call them. Brand-agnostic; no model state needed.
 */
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { actionCatalog } from '@sylang/actions'

export const Route = createFileRoute('/api/actions')({
  server: {
    handlers: {
      GET: async () => json({ ok: true, actions: actionCatalog() }),
    },
  },
})
