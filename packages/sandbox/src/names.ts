/**
 * Names of sandbox Durable Objects, and what a name says about where the sandbox runs.
 *
 * A folder's sandbox is `folder:<folderId>`; on Daytona and Archil each person has one of their own
 * in each organization, `user:<orgId>:<userId>`. A sandbox on a person's own machine is
 * `local:<orgId>:<userId>:<deviceId>`, whatever the deployment runs its other sandboxes on.
 */

/** The providers a sandbox can run on. See `providers/registry.ts`. */
export type SandboxProviderId =
  | 'memory'
  | 'cloudflare'
  | 'daytona'
  | 'archil'
  | 'local'
  | 'microsandbox'

/** The sandbox a person keeps on one of their own machines. */
export function localSandboxName(orgId: string, userId: string, deviceId: string): string {
  return `local:${orgId}:${userId}:${deviceId}`
}

/** Whether the sandbox runs on a person's own machine. */
export function isLocalSandbox(sandboxName: string): boolean {
  return sandboxName.startsWith('local:')
}

/** The machine a local sandbox runs on. Null for any other sandbox. */
export function deviceOfSandbox(sandboxName: string): string | null {
  const [kind, , , deviceId] = sandboxName.split(':')

  return kind === 'local' && deviceId !== undefined && deviceId !== '' ? deviceId : null
}

/**
 * The provider a sandbox runs on. A local sandbox says so in its name; every other sandbox runs
 * on the deployment's provider, `SHUTTLE_WORKSPACE_MODE` (`container` is Cloudflare's).
 */
export function providerIdForSandbox(
  sandboxName: string,
  env: { readonly SHUTTLE_WORKSPACE_MODE?: string },
): SandboxProviderId {
  if (isLocalSandbox(sandboxName)) {
    return 'local'
  }

  switch (env.SHUTTLE_WORKSPACE_MODE) {
    case 'container':
    case 'cloudflare':
      return 'cloudflare'
    case 'daytona':
      return 'daytona'
    case 'archil':
      return 'archil'
    case 'microsandbox':
      return 'microsandbox'
    case undefined:
    default:
      return 'memory'
  }
}

/**
 * Whether a session's work can be carried into or out of this sandbox. It travels as git
 * branches, which a sandbox with no machine behind it cannot push or fetch.
 */
export function sandboxCarriesWork(
  sandboxName: string,
  env: { readonly SHUTTLE_WORKSPACE_MODE?: string },
): boolean {
  return providerIdForSandbox(sandboxName, env) !== 'memory'
}

/**
 * Whether this sandbox is one person's, with their sign-ins in it. On Archil that is a person's
 * own sandbox (`user:<orgId>:<userId>`); any other name there is one a host runs on its own key.
 */
export function sandboxIsPersonal(
  sandboxName: string,
  env: { readonly SHUTTLE_WORKSPACE_MODE?: string; readonly SHUTTLE_PERSONAL_SANDBOXES?: string },
): boolean {
  if (isLocalSandbox(sandboxName)) {
    return true
  }

  if (env.SHUTTLE_WORKSPACE_MODE === 'archil') {
    return sandboxName.startsWith('user:') && orgOfSandbox(sandboxName) !== null
  }

  return sandboxesArePersonal(env)
}

/**
 * Whether the deployment keeps a person's own sandbox at all. A host that runs every sandbox on its
 * own key sets `SHUTTLE_PERSONAL_SANDBOXES=off`: a session then stays in the sandbox it was bound
 * to whoever gives it work, and no person's sandbox is ever made.
 */
export function personalSandboxesAllowed(env: {
  readonly SHUTTLE_PERSONAL_SANDBOXES?: string
}): boolean {
  return env.SHUTTLE_PERSONAL_SANDBOXES?.trim().toLowerCase() !== 'off'
}

/** The sandbox that belongs to one person in an organization. */
export function userSandboxName(orgId: string, userId: string): string {
  return `user:${orgId}:${userId}`
}

/**
 * The sandbox a person signs in to coding agents in, where sandboxes are not each person's own.
 * It names the organization, so the same person in two organizations signs in twice, apart.
 */
export function connectionsSandboxName(orgId: string, userId: string): string {
  return `connections:${orgId}:${userId}`
}

/** The organization a person's sandbox belongs to. Null for a sandbox that is not a person's. */
export function orgOfSandbox(sandboxName: string): string | null {
  const [kind, orgId, userId] = sandboxName.split(':')

  return (kind === 'user' || kind === 'local') &&
    orgId !== undefined &&
    orgId !== '' &&
    userId !== undefined &&
    userId !== ''
    ? orgId
    : null
}

/** The person a sandbox belongs to. Null for a sandbox that is not a person's. */
export function userOfSandbox(sandboxName: string): string | null {
  const [kind, orgId, userId] = sandboxName.split(':')

  return (kind === 'user' || kind === 'local') &&
    orgId !== undefined &&
    orgId !== '' &&
    userId !== undefined &&
    userId !== ''
    ? userId
    : null
}

/**
 * Whether the deployment's own sandboxes are per person, which they are on Daytona and Archil
 * unless `SHUTTLE_PERSONAL_SANDBOXES` is off.
 */
export function sandboxesArePersonal(env: {
  readonly SHUTTLE_WORKSPACE_MODE?: string
  readonly SHUTTLE_PERSONAL_SANDBOXES?: string
}): boolean {
  return (
    personalSandboxesAllowed(env) &&
    (env.SHUTTLE_WORKSPACE_MODE === 'daytona' || env.SHUTTLE_WORKSPACE_MODE === 'archil')
  )
}

/** The seeded demo repository, and how to tell it apart. Defined with `RepoRef`. */
export { DEMO_REPO, isDemoRepo } from '@shuttle/git/repo-ref'
