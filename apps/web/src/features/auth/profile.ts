import { queryOptions } from '@tanstack/react-query'

import { authClient } from './auth-client'

/**
 * What the profile page reads and changes about the signed-in person. Sign-in keeps its own
 * client, so none of this is one of the Worker's routes.
 */

/** Better Auth's name for the account that holds an email address and a password. */
const PASSWORD_PROVIDER = 'credential'

/** The shortest password Better Auth accepts, as on the sign-in page. */
export const MIN_PASSWORD_LENGTH = 8

export interface SignInMethods {
  /** False for someone who has only ever signed in through a provider such as GitHub. */
  readonly password: boolean
}

/** The ways the signed-in person can sign in, which decide what the page offers to change. */
export const signInMethodsQuery = queryOptions({
  queryKey: ['auth', 'sign-in-methods'] as const,
  queryFn: async (): Promise<SignInMethods> => {
    const listed = await authClient.listAccounts()

    if (listed.error) {
      throw new Error(listed.error.message ?? 'Could not load how you sign in.')
    }

    return {
      password: listed.data.some((account) => account.providerId === PASSWORD_PROVIDER),
    }
  },
})

/** The names of the organizations the signed-in person belongs to, by id. */
export const organizationNamesQuery = queryOptions({
  queryKey: ['auth', 'organization-names'] as const,
  queryFn: async (): Promise<Record<string, string>> => {
    const listed = await authClient.organization.list()

    if (listed.error) {
      throw new Error(listed.error.message ?? 'Could not load your organizations.')
    }

    return Object.fromEntries(
      listed.data.map((organization) => [organization.id, organization.name]),
    )
  },
})

export async function changeName(name: string): Promise<void> {
  const changed = await authClient.updateUser({ name })

  if (changed.error) {
    throw new Error(changed.error.message ?? 'Your name could not be changed.')
  }
}

export interface PasswordChange {
  readonly currentPassword: string
  readonly newPassword: string
}

/** Changes the password and signs out every other browser, which may be why it is changed. */
export async function changePassword({
  currentPassword,
  newPassword,
}: PasswordChange): Promise<void> {
  const changed = await authClient.changePassword({
    currentPassword,
    newPassword,
    revokeOtherSessions: true,
  })

  if (changed.error) {
    // Better Auth says only "Invalid password", which does not say which of the two it means.
    if (changed.error.code === 'INVALID_PASSWORD') {
      throw new Error('That is not your current password.')
    }

    throw new Error(changed.error.message ?? 'Your password could not be changed.')
  }
}
