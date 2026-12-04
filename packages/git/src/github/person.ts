import { z } from 'zod'

import type { GitEnv } from '../env'
import { githubFetch } from './client'

const PersonSchema = z.object({ login: z.string() })

/**
 * The GitHub login a person's token acts as: who a pull request opened with it is by. Null when
 * the token is empty or GitHub no longer accepts it.
 */
export async function githubLoginOf(env: GitEnv, token: string): Promise<string | null> {
  if (token.trim() === '') {
    return null
  }

  const response = await githubFetch(env, '/user', { token })

  if (!response.ok) {
    return null
  }

  const person = PersonSchema.safeParse(await response.json().catch(() => null))

  return person.success ? person.data.login : null
}
