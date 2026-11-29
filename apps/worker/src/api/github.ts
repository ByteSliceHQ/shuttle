import { ORPCError } from '@orpc/server'
import { z } from 'zod'

import type { GithubAccountAccess } from '@shuttle/api'
import { ensureWorkspaceQuietly } from '@shuttle/engine/bootstrap'
import { workspaceRunId } from '@shuttle/engine/config'
import { loomsStub } from '@shuttle/engine/looms-stub'
import { isOrgAdmin } from '@shuttle/engine/tenancy/access'
import { getInstallation, listInstallationRepos } from '@shuttle/git/github/app'

import { getAuth } from '../auth/auth'
import type { ShuttleEnv } from '../env'
import { connectAccount, disconnectAccount } from '../github/accounts'
import { appVisibility } from '../github/app-visibility'
import {
  githubPersonOf,
  listAccessibleInstallations,
  type AccessibleInstallation,
} from '../github/user-link'
import { GITHUB_NOT_CONNECTED, githubTokenOf } from '../github/user-token'
import { installationConnected } from '../tenancy/installations'
import { api, forbidden, notFound } from './base'

const ConnectedInstallation = z.object({
  installationId: z.number(),
  account: z.object({ login: z.string(), type: z.string(), avatarUrl: z.string() }),
})

/** The part of the workspace tree projection that names the connected installations. */
const InstallationsProjection = z.object({
  value: z
    .object({
      // One entry that does not read is left out; the rest are still the connected accounts.
      installations: z.record(z.string(), ConnectedInstallation.nullable().catch(null)).optional(),
    })
    .nullish(),
})

/** The GitHub App installations connected to an organization, as its workspace lists them. */
async function connectedInstallations(
  env: ShuttleEnv,
  orgId: string,
): Promise<z.infer<typeof ConnectedInstallation>[]> {
  const runId = workspaceRunId(env, orgId)

  const response = await loomsStub(env.LOOMS_RUN, runId).fetch(
    new Request(`https://shuttle.internal/runs/${runId}/projections/workspaceTree`),
  )

  if (!response.ok) {
    return []
  }

  const body = InstallationsProjection.safeParse(await response.json())

  return Object.values(body.data?.value?.installations ?? {}).filter((item) => item !== null)
}

/**
 * The page on GitHub where a connected installation's repositories are chosen, as GitHub names
 * it. Null when GitHub would not say, which leaves the account listed without the link.
 */
async function settingsUrlOf(env: ShuttleEnv, installationId: number): Promise<string | null> {
  try {
    const url = (await getInstallation(env, installationId))?.htmlUrl ?? ''

    return url !== '' ? url : null
  } catch {
    return null
  }
}

function database(env: ShuttleEnv): D1Database {
  if (!env.AUTH_DB) {
    throw new ORPCError('SERVICE_UNAVAILABLE', { message: 'AUTH_DB is not configured' })
  }

  return env.AUTH_DB
}

export const githubRouter = {
  repos: api.github.repos.handler(async ({ input, context: { env, actor } }) => {
    await ensureWorkspaceQuietly(env, actor.orgId)

    const query = (input.q ?? '').trim().toLowerCase()
    const installations = await connectedInstallations(env, actor.orgId)

    if (installations.length === 0) {
      return { repos: [], note: 'No GitHub accounts connected.' }
    }

    // Every connected account is searched together. One that GitHub will not answer for (the App
    // was suspended or uninstalled there) leaves the others' repositories in the list.
    const settled = await Promise.allSettled(
      installations.map((installation) => listInstallationRepos(env, installation.installationId)),
    )

    const repos = settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
    const failed = settled.filter((result) => result.status === 'rejected')

    for (const result of failed) {
      console.error('github repos failed', result.reason)
    }

    const filtered =
      query !== ''
        ? repos.filter(
            (repo) =>
              repo.fullName.toLowerCase().includes(query) ||
              repo.name.toLowerCase().includes(query) ||
              repo.owner.toLowerCase().includes(query),
          )
        : repos

    return {
      repos: filtered.slice(0, 50).map((repo) => ({
        installationId: repo.installationId,
        owner: repo.owner,
        name: repo.name,
        fullName: repo.fullName,
        defaultBranch: repo.defaultBranch,
        private: repo.private,
      })),
      note:
        failed.length > 0
          ? `${failed.length} of ${settled.length} GitHub accounts could not be reached.`
          : undefined,
    }
  }),

  access: api.github.access.handler(async ({ context: { env, actor, request } }) => {
    await ensureWorkspaceQuietly(env, actor.orgId)

    const userToken = await githubTokenOf(getAuth(env), request.headers)

    const [visibility, connected, you, accessible] = await Promise.all([
      appVisibility(env),
      connectedInstallations(env, actor.orgId),
      userToken !== null ? githubPersonOf(userToken).catch(() => null) : null,
      // A token GitHub has stopped accepting lists nothing, as if no account were linked.
      userToken !== null
        ? listAccessibleInstallations(env, userToken).catch((): AccessibleInstallation[] => [])
        : [],
    ])

    const mine = new Map(accessible.map((installation) => [installation.id, installation]))
    const connectedIds = new Set(connected.map((installation) => installation.installationId))

    const accounts: GithubAccountAccess[] = await Promise.all(
      connected.map(async (installation) => {
        const own = mine.get(installation.installationId)

        return {
          ...installation,
          connected: true,
          yours: own !== undefined,
          settingsUrl:
            own !== undefined && own.htmlUrl !== ''
              ? own.htmlUrl
              : await settingsUrlOf(env, installation.installationId),
        }
      }),
    )

    for (const installation of accessible) {
      if (!connectedIds.has(installation.id)) {
        accounts.push({
          installationId: installation.id,
          account: installation.account,
          connected: false,
          yours: true,
          settingsUrl: installation.htmlUrl !== '' ? installation.htmlUrl : null,
        })
      }
    }

    // Connected accounts first, each group by name.
    accounts.sort((a, b) =>
      a.connected === b.connected
        ? a.account.login.localeCompare(b.account.login)
        : Number(b.connected) - Number(a.connected),
    )

    return {
      you,
      canManage: isOrgAdmin(actor),
      accounts,
      canInstall: (env.GITHUB_APP_SLUG ?? '') !== '',
      installableOnlyOn: visibility?.private === true ? visibility.owner : null,
    }
  }),

  connect: api.github.connect.handler(async ({ input, context: { env, actor, request } }) => {
    if (!isOrgAdmin(actor)) {
      throw forbidden('Only an owner or admin can connect a GitHub account.')
    }

    const db = database(env)
    const userToken = await githubTokenOf(getAuth(env), request.headers)

    if (userToken === null) {
      // The same reason a pull request route gives, so a client asks for the same thing.
      throw new ORPCError('CONFLICT', {
        message: GITHUB_NOT_CONNECTED,
        data: { message: 'Link your GitHub account to connect the accounts you can access.' },
      })
    }

    // The App can read every installation, so the id proves nothing: GitHub has to say this
    // person can access it.
    const installation = (await listAccessibleInstallations(env, userToken)).find(
      (item) => item.id === input.installationId,
    )

    if (installation === undefined) {
      throw notFound('GitHub does not list that account among the ones you can access.')
    }

    await connectAccount(env, db, actor.orgId, installation)

    return { installationId: installation.id, account: installation.account }
  }),

  disconnect: api.github.disconnect.handler(async ({ input, context: { env, actor } }) => {
    if (!isOrgAdmin(actor)) {
      throw forbidden('Only an owner or admin can disconnect a GitHub account.')
    }

    const db = database(env)
    const { installationId } = input

    const listed = (await connectedInstallations(env, actor.orgId)).some(
      (installation) => installation.installationId === installationId,
    )

    // Either record is enough: one left behind by a half-finished change is cleared here too.
    if (!listed && !(await installationConnected(db, installationId, actor.orgId))) {
      throw notFound('That GitHub account is not connected.')
    }

    return {
      installationId,
      unlinked: await disconnectAccount(env, db, actor.orgId, installationId),
    }
  }),
}
