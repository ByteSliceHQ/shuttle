import { z } from 'zod'

import { PLAN_ITEM_ID_PATTERN, PLAN_LIMITS, planProblem } from '@shuttle/core/session-progress'
import { asEffectsTool } from '@swirls/looms/agent'
import { invoke, type JsonValue, type RuntimeEffect } from '@swirls/looms/core'

import { planItemJson } from '../../session/json-object'

/** The name of the tool, for Shuttle's own agents and for a vendor agent alike. */
export const UPDATE_PLAN_TOOL = 'update_plan'

export const PlanItemInput = z.object({
  id: z
    .string()
    .min(1)
    .max(PLAN_LIMITS.id)
    .regex(PLAN_ITEM_ID_PATTERN)
    .describe(
      'A short name that stays the same from one update to the next, such as "tests". Letters, digits, ".", "_" and "-".',
    ),
  title: z.string().trim().min(1).max(PLAN_LIMITS.title).describe('The step, in a few words.'),
  status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']),
  detail: z
    .string()
    .max(PLAN_LIMITS.detail)
    .optional()
    .describe('A line or two on where the step stands, when that helps.'),
})

/** What `update_plan` takes: the whole plan, in order. */
export const UpdatePlanInput = z
  .object({ items: z.array(PlanItemInput).max(PLAN_LIMITS.items).readonly() })
  .superRefine((plan, check) => {
    const problem = planProblem(plan.items)

    if (problem !== null) {
      check.addIssue({ code: 'custom', message: problem, path: ['items'] })
    }
  })

export type UpdatePlanInput = z.infer<typeof UpdatePlanInput>

export const UPDATE_PLAN_DESCRIPTION = [
  'Write the plan of this session: the steps of the work and how far each has got. The people following the session see where the work stands from it, so keep it current: call it when you start, and again whenever a step starts, finishes or is dropped.',
  'Send the whole list every time, in order, with each step as pending, in_progress, completed or cancelled. Keep each id the same between calls. Have one step in_progress while you work.',
  'A step the session was given by whoever runs it is theirs: you move it along under the id it has, but you cannot remove or rename it, and one you leave out is put back. You may add steps of your own. The answer is the plan as it was recorded, so read it for the ids to keep.',
].join(' ')

/** The instruction that tells an agent the tool is there and when to reach for it. */
export const UPDATE_PLAN_INSTRUCTIONS = `Keep the session's plan current with ${UPDATE_PLAN_TOOL}: write the steps when you start on work of more than one step, and call it again as each step starts, finishes or is dropped. If the session was given a plan, move those steps along under the ids they have. Skip it for a question or a one-step change.`

/** What `update_plan` does with `input`, which Looms has already checked is `UpdatePlanInput`. */
export function updatePlanEffects(
  input: JsonValue,
  ctx: { readonly threadId: string; readonly toolCallId: string },
): RuntimeEffect[] {
  const { items } = UpdatePlanInput.parse(input)

  return [
    invoke(
      'shuttle.updatePlan',
      {
        items: items.map(planItemJson),
        source: 'agent',
        by: ctx.threadId,
        toolCallId: ctx.toolCallId,
      },
      `update_plan_${ctx.toolCallId}`,
    ),
  ]
}

/**
 * Writes the session's plan as a durable event, for Shuttle's own agents. A vendor agent's
 * `update_plan` goes through the same store, so both follow the same rules.
 */
export function createUpdatePlanTool() {
  return asEffectsTool({
    name: UPDATE_PLAN_TOOL,
    description: UPDATE_PLAN_DESCRIPTION,
    input: UpdatePlanInput,
    effects: updatePlanEffects,
    // Answered with the plan as it was recorded, the host's steps the agent left out among
    // them, or with why the write was refused.
    waitOn: (ctx) => ({
      type: ['shuttle.plan.updated', 'shuttle.plan.refused'],
      match: { toolCallId: ctx.toolCallId },
    }),
  })
}
