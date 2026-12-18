import { ASK_USER_TOOL, AskUserInput, askUserGate } from '@shuttle/api'
import { asEffectsTool } from '@swirls/looms/agent'
import { gate } from '@swirls/looms/approval'
import type { JsonValue, RuntimeEffect } from '@swirls/looms/core'

/** The gate `ask_user` raises for `input`, which Looms has already checked is `AskUserInput`. */
export function askUserEffects(input: JsonValue): RuntimeEffect[] {
  return gate(askUserGate(AskUserInput.parse(input)))
}

/**
 * Pauses the session on questions only a person can answer, as an approval gate. A vendor agent's
 * `ask_user` raises the same gate (`askUserGate`), so the person answers both the same way.
 */
export function createAskUserTool() {
  return asEffectsTool({
    name: ASK_USER_TOOL,
    description:
      'Pause the session to ask the person one to four questions you cannot go on without: a choice between approaches with real trade-offs, a requirement that is unclear, or something only they know. Each question has a short header (at most 30 characters), the question itself, two to four options (a label and what choosing it means) and whether several options may be chosen. The person may also answer in their own words. NEVER call this for status updates, progress notes, or routine work.',
    input: AskUserInput,
    effects: askUserEffects,
    waitOn: { type: 'approval.decided' },
  })
}
