/**
 * Map Supabase identity → ontology governance roles, and the brand-agnostic
 * default policy (Sprint 12–13, Part B).
 *
 * The studio's identity system (Supabase) has no governance-role column yet, so
 * roles are resolved from a *brand-agnostic config* — an allowlist of the users
 * who hold each elevated role, keyed by user id, email, or GitHub login. The
 * config is supplied by the host (env today; a `user_roles` table later) and the
 * resolver is a pure function so it is trivially testable and reusable.
 *
 * Nothing here branches on brand: both Hermes Studio and Sylang Studio share the
 * same role model and the same default policy.
 */

import { definePolicy, type Policy } from './policy'

/** The governance roles the studio understands. Extend as the model grows. */
export type GovernanceRole = 'engineer' | 'safety' | 'admin'

/** Every authenticated user holds this baseline role. */
export const BASELINE_ROLE: GovernanceRole = 'engineer'

/**
 * The default, brand-agnostic governance policy.
 *
 * "Only the Safety role may change a safety level (ASIL/SIL)" — the canonical
 * Sprint 12–13 rule. `admin` is included so platform owners are never locked
 * out of their own safety properties.
 */
export const DEFAULT_GOVERNANCE_POLICY: Policy = definePolicy([
  {
    id: 'safety-owns-asil',
    property: 'safetylevel',
    allowRoles: ['safety', 'admin'],
    description: 'Only the Safety role may change a safety level (ASIL/SIL).',
  },
])

/** The subset of an authenticated user needed to resolve roles. */
export interface ActorIdentity {
  userId: string
  email?: string | null
  githubLogin?: string | null
}

/**
 * Allowlists of the users who hold each elevated role. Each entry may be a user
 * id, an email, or a GitHub login (matched case-insensitively). This is the
 * brand-agnostic governance config the host provides.
 */
export interface GovernanceConfig {
  safety?: string[]
  admin?: string[]
}

function norm(s: string | null | undefined): string {
  return (s ?? '').trim().toLowerCase()
}

/** True when any of the actor's identifiers appears in `allow`. */
function inAllowlist(actor: ActorIdentity, allow: string[] | undefined): boolean {
  if (!allow || allow.length === 0) return false
  const set = new Set(allow.map(norm).filter(Boolean))
  return [actor.userId, actor.email, actor.githubLogin].some((id) => {
    const n = norm(id)
    return n.length > 0 && set.has(n)
  })
}

/**
 * Resolve the governance roles an actor holds: always the baseline role, plus
 * any elevated role whose allowlist the actor matches. Deterministic and ordered
 * (engineer, safety, admin).
 */
export function resolveActorRoles(
  actor: ActorIdentity,
  config: GovernanceConfig,
): GovernanceRole[] {
  const roles: GovernanceRole[] = [BASELINE_ROLE]
  if (inAllowlist(actor, config.safety)) roles.push('safety')
  if (inAllowlist(actor, config.admin)) roles.push('admin')
  return roles
}

/** Parse a comma/space/newline-separated allowlist env value into a list. */
function parseList(value: string | undefined): string[] {
  if (!value) return []
  return value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
}

/**
 * Load the brand-agnostic governance config from the environment.
 *
 *   SYLANG_SAFETY_USERS = "alice@x.com, bob, <uuid>"   → who holds `safety`
 *   SYLANG_ADMIN_USERS  = "carol@x.com"                → who holds `admin`
 *
 * Returns empty allowlists when unset (everyone is a baseline `engineer`), which
 * keeps the default policy a no-op until governance is deliberately configured.
 */
export function loadGovernanceConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): GovernanceConfig {
  return {
    safety: parseList(env.SYLANG_SAFETY_USERS),
    admin: parseList(env.SYLANG_ADMIN_USERS),
  }
}
