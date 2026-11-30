import type { JsonValue } from '@swirls/looms/core'

import { sessionStacksOf, type SessionStacks } from './stack-state'

export const SESSION_STACKS_KEY = 'shuttle:session-stacks'

const memoryStacks = new Map<string, SessionStacks>()

export async function writeSessionStacks(
  storage: DurableObjectStorage | undefined,
  runId: string,
  stacks: SessionStacks,
): Promise<void> {
  if (storage) {
    await storage.put(SESSION_STACKS_KEY, stacks)
    return
  }

  memoryStacks.set(runId, stacks)
}

/** The stacks a session has published, as this release or an earlier one stored them. */
export async function readSessionStacks(
  storage: DurableObjectStorage | undefined,
  runId: string,
): Promise<SessionStacks> {
  if (storage) {
    return sessionStacksOf(await storage.get<JsonValue>(SESSION_STACKS_KEY))
  }

  return memoryStacks.get(runId) ?? {}
}
