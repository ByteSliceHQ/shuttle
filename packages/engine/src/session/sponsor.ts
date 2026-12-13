import type { LlmCompleteArgs } from '@swirls/looms/agent'

import { isServiceActorId } from '../ports/identity'
import { readSessionAccess } from '../tenancy/access'

/**
 * Whose sign-in a session's vendor agents run on: the person who most recently gave it work.
 *
 * A task or correction reaches an agent as a user message named after its author (see
 * `route-effects.ts`). The agent thread takes one such message at a time, so the latest one in a
 * turn's messages is the person that turn is working for. Until anyone has asked for something,
 * that is the session's owner.
 *
 * The answer is remembered, because the agents a conductor delegates to see only the conductor's
 * instructions, with nobody's name on them.
 *
 * A message a host sent as an organization (`service_<name>`, see `ports/identity.ts`) is nobody's:
 * the turn it starts, and the turns that one delegates, work for the organization and have no
 * sponsor until a person asks again.
 */

export const SPONSOR_STORAGE_KEY = 'shuttle:sponsor'

type SponsorStorage = Pick<DurableObjectStorage, 'get' | 'put'>

/** The author of the latest message in `messages` that asked for work, if any did. */
function askerOfMessages(messages: LlmCompleteArgs['messages']): string | null {
  const asked = messages
    .toReversed()
    .find((message) => message.role === 'user' && message.name !== undefined && message.name !== '')

  return asked?.name ?? null
}

/** The person who wrote the latest message that asked for work. Nobody when a service did. */
export function sponsorOfMessages(messages: LlmCompleteArgs['messages']): string | null {
  const asked = askerOfMessages(messages)

  return asked === null || isServiceActorId(asked) ? null : asked
}

/**
 * The current sponsor, without looking at a turn: the remembered one, else the owner. Nobody
 * when the last to ask was an organization's service.
 */
export async function readSponsor(storage: SponsorStorage): Promise<string | null> {
  const remembered = await storage.get<string>(SPONSOR_STORAGE_KEY)

  if (remembered !== undefined && isServiceActorId(remembered)) {
    return null
  }

  return remembered ?? (await readSessionAccess(storage))?.ownerId ?? null
}

/** Who a turn is for, worked out without remembering it: see `rememberAsker`. */
export interface TurnAsker {
  /** The person the turn works for. Nobody when a service asked, or no one has. */
  readonly sponsorId: string | null
  /** The author of the message that asked, a service included; null when the turn names none. */
  readonly asked: string | null
}

/** The sponsor of the turn that `messages` belongs to, without remembering it. */
export async function askerOfTurn(
  storage: SponsorStorage,
  messages: LlmCompleteArgs['messages'],
): Promise<TurnAsker> {
  const asked = askerOfMessages(messages)

  if (asked === null) {
    return { sponsorId: await readSponsor(storage), asked }
  }

  return { sponsorId: isServiceActorId(asked) ? null : asked, asked }
}

/**
 * Remembers who asked, for the turns this one delegates. Who asked is remembered as it is, a
 * service included, so those turns work for the same party. Only a turn that goes ahead does this:
 * one refused leaves the session working for whoever it was working for.
 */
export async function rememberAsker(storage: SponsorStorage, asker: TurnAsker): Promise<void> {
  if (asker.asked !== null && (await storage.get<string>(SPONSOR_STORAGE_KEY)) !== asker.asked) {
    await storage.put(SPONSOR_STORAGE_KEY, asker.asked)
  }
}

/** The sponsor of the turn that `messages` belongs to, remembered for the turns it delegates. */
export async function resolveSponsor(
  storage: SponsorStorage,
  messages: LlmCompleteArgs['messages'],
): Promise<string | null> {
  const asker = await askerOfTurn(storage, messages)

  await rememberAsker(storage, asker)

  return asker.sponsorId
}

/** Whether the last to ask for work was an organization's service rather than a person. */
export async function askedByService(storage: Pick<DurableObjectStorage, 'get'>): Promise<boolean> {
  const remembered = await storage.get<string>(SPONSOR_STORAGE_KEY)

  return remembered !== undefined && isServiceActorId(remembered)
}
