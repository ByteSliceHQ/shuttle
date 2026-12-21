import { z } from 'zod'

import type { SessionLaunch } from '../team/describe'

const WorkProjection = z.object({
  value: z.object({ team: z.string().optional(), review: z.boolean().optional() }).nullish(),
})

/**
 * What a session was started with, as far as its team goes, read from its `work` projection by
 * the session's own Durable Object. A session that has not started yet, or one that cannot be
 * read, names no team.
 */
export async function readSessionLaunch(
  projection: () => Promise<Response>,
): Promise<SessionLaunch> {
  const body = await projection()
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null)

  const value = WorkProjection.safeParse(body).data?.value

  return { team: value?.team ?? null, review: value?.review === true }
}
