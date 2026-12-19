import { SessionInputSchema } from '@shuttle/core/session'
import { DEFAULT_DEFINITION_VERSION, defineKind } from '@swirls/looms/core'

export function defineShuttleSession(def: {
  readonly name: string
  readonly description?: string
  readonly version?: string
}) {
  return defineKind('shuttle-session', {
    name: def.name,
    version: def.version ?? DEFAULT_DEFINITION_VERSION,
    description: def.description,
    input: SessionInputSchema,
  })
}

export const codingSession = defineShuttleSession({
  name: 'coding',
  description: 'Root coding session: a team of agents led by one that takes every message',
})

export const reviewSession = defineShuttleSession({
  name: 'review',
  description: 'Pull request review session with reviewer agent',
})
