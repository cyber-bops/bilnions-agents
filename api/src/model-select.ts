import type { Deps } from './env'
import { onAccount, bestOf, unavailableModels } from './groq'
import { routeModel, fixedDecision, PREFERRED_IDS, type ModelRoutingDecision, type TaskCategory, type RoutingPolicy } from './model-registry'
import { approvedFor, routingEnabled, type Role } from './model-profiles'

export type Selected = ModelRoutingDecision & { chosen: string }
const ROLE: Partial<Record<TaskCategory, Role>> = { planning: 'plan', reviewing: 'review', acting: 'act', extraction: 'extract', writing: 'write' }

/**
 * Pick the model for a task and return the complete decision (kept for audit).
 * Order of authority:
 *  1. A benchmark-approved profile for the role, only when ICM_MODEL_ROUTING is on (none approved today).
 *  2. routeModel over the models the account offers, skipping any set aside right now.
 *  3. If nothing in the registry fits what the account offers, the best model the account has,
 *     then the agent's own model: the behaviour before routing existed.
 * Never throws for lack of a model; model listing failure means "assume the registry".
 */
export async function selectModel(d: Deps, task: TaskCategory, agentModel: string): Promise<Selected> {
  // the account's model list is cached for five minutes: it does not change turn to turn,
  // and fetching it before every plan and review was an extra round trip each time
  const available = await onAccount(d).catch(() => [] as string[])
  const role = ROLE[task]
  if (role && routingEnabled(d.env)) {
    const approved = approvedFor(role, available)
    if (approved) return fixedDecision(task, approved, 'approved_profile', `approved for ${role}`) as Selected
  }
  const policy: RoutingPolicy = d.env.MODEL_ROUTING_POLICY === 'cost' ? 'cost' : 'quality'
  const decision = routeModel({ task, available, unavailable: unavailableModels(PREFERRED_IDS, 2500), policy })
  if (decision.chosen) return decision as Selected
  const fallback = bestOf(available) ?? agentModel
  return { ...decision, policy: 'pinned', chosen: fallback, reason: `${decision.reason}; fell back to ${fallback}` }
}
