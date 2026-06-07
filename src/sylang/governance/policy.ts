/**
 * Sylang governance policy — fine-grained, role-based access rules (Sprint 12–13).
 *
 * ──────────────────────────────────────────────────────────────────────────
 * THIS IS A MIRROR of `@sylang/actions`'s `policy.ts` (the canonical source
 * lives in the sylang-core monorepo at packages/actions/src/policy.ts). It is
 * vendored here only because `@sylang/actions` is not published to npm yet;
 * once it is, replace this file with `export * from '@sylang/actions'`. Keep the
 * two in sync — same as the store adapter mirror in `../store/adapter.ts`.
 * ──────────────────────────────────────────────────────────────────────────
 *
 * A {@link Policy} is evaluated at two choke-points:
 *   - WRITE — inside the engine's `runAction` (server tier), before any file
 *     write, so an unauthorised actor is blocked *by policy, not by convention*.
 *   - READ — by the OQL layer, via {@link canRead}, so the same rules also gate
 *     what an actor may see.
 *
 * Open by default (an operation matching no rule is allowed) and deny-overrides
 * (any matching rule the actor does not satisfy denies the operation), so policy
 * is a strictly additive restriction layer. The policy is brand-agnostic data;
 * mapping Supabase identity onto roles is `./roles.ts`.
 */

/** What an operation touches, used to match {@link PolicyRule}s. */
export interface PolicySubject {
  /** The action being performed, e.g. `setSafetyLevel`. */
  action?: string
  /** The target's object-type (the symbol `kind`), e.g. `requirement`. */
  objectType?: string
  /** The property being written/read, e.g. `safetylevel`. */
  property?: string
}

/** One governance rule. Unspecified matchers are wildcards. */
export interface PolicyRule {
  /** Stable id, surfaced in the denial reason (e.g. `safety-owns-asil`). */
  id: string
  /** Match only this action id. Omit to match any action. */
  action?: string
  /** Match only this object-type / symbol kind. Omit to match any. */
  objectType?: string
  /** Match only when this property is touched. Omit to match any. */
  property?: string
  /** Roles allowed to perform the matched operation. Empty = nobody. */
  allowRoles: string[]
  /** Human-readable explanation, surfaced verbatim on denial. */
  description?: string
}

/** An evaluable policy — just its ordered rules. */
export interface Policy {
  rules: PolicyRule[]
}

/** Convenience constructor — keeps call-sites tidy and types inferred. */
export function definePolicy(rules: PolicyRule[]): Policy {
  return { rules }
}

/** True when `rule` applies to `subject` (specified matchers must all equal). */
function ruleApplies(rule: PolicyRule, subject: PolicySubject): boolean {
  if (rule.action !== undefined && rule.action !== subject.action) return false
  if (rule.objectType !== undefined && rule.objectType !== subject.objectType) return false
  if (rule.property !== undefined && rule.property !== subject.property) return false
  return true
}

/** True when `roles` satisfies `rule.allowRoles` (any-of; empty allows nobody). */
function roleSatisfies(rule: PolicyRule, roles: readonly string[]): boolean {
  return rule.allowRoles.some((r) => roles.includes(r))
}

/**
 * Core decision: evaluate every applicable rule against the actor's roles.
 * Deny-overrides — returns the first applicable rule the actor does not satisfy,
 * or `undefined` when the operation is permitted.
 */
export function decide(
  policy: Policy,
  subject: PolicySubject,
  actorRoles: readonly string[],
): PolicyRule | undefined {
  for (const rule of policy.rules) {
    if (ruleApplies(rule, subject) && !roleSatisfies(rule, actorRoles)) {
      return rule
    }
  }
  return undefined
}

/** True when the actor may READ a subject under the policy (OQL choke-point). */
export function canRead(
  policy: Policy,
  subject: PolicySubject,
  actorRoles: readonly string[],
): boolean {
  return decide(policy, subject, actorRoles) === undefined
}

/** Build the human-readable denial message for a rule. */
export function denialMessage(
  rule: PolicyRule,
  subject: PolicySubject,
  actorRoles: readonly string[],
): string {
  const what = [
    subject.action && `action '${subject.action}'`,
    subject.property && `property '${subject.property}'`,
    subject.objectType && `on ${subject.objectType}`,
  ]
    .filter(Boolean)
    .join(' ')
  const need =
    rule.allowRoles.length > 0
      ? `role(s) [${rule.allowRoles.join(', ')}]`
      : 'no role (operation locked)'
  const have = actorRoles.length > 0 ? `[${actorRoles.join(', ')}]` : '[none]'
  const why = rule.description ? ` — ${rule.description}` : ''
  return `Policy '${rule.id}' denies ${what || 'this operation'}: requires ${need}, actor has ${have}.${why}`
}
