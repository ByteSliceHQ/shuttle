import type { Pierre } from '@pierre/sdk'

import {
  codeStorageClient,
  codeStorageConfigured,
  codeStorageGitUrl,
  ensureScratchRepo,
  gitBasicAuth,
  scratchRepoName,
  sessionToken,
} from './client'

/**
 * Where a session with no repository of its own (the seeded demo repository) keeps its work
 * between sandboxes: a scratch repository made for that session alone with Shuttle's own Code
 * Storage key. It mirrors nothing. Null when the key is not configured or the session belongs to
 * no organization.
 */
export async function scratchRemote(
  env: { readonly PIERRE_ORG?: string; readonly PIERRE_PRIVATE_KEY?: string },
  orgId: string | null,
  runId: string,
): Promise<{ readonly url: string; readonly basicAuth: string } | null> {
  if (orgId === null || orgId === '' || !codeStorageConfigured(env)) {
    return null
  }

  const client = codeStorageClient(env)
  const repoName = scratchRepoName(orgId, runId)

  await ensureScratchRepo(client, repoName)

  return {
    url: codeStorageGitUrl(env, repoName, 'ephemeral'),
    basicAuth: gitBasicAuth(await sessionToken(client, repoName, runId)),
  }
}

/**
 * The scratch repository of a session with no repository of its own, and a client that reads and
 * deletes it, signed with Shuttle's own key. Null when the key is not configured or the session
 * belongs to no organization.
 */
export function scratchPlace(
  env: { readonly PIERRE_ORG?: string; readonly PIERRE_PRIVATE_KEY?: string },
  orgId: string | null,
  runId: string,
): { readonly repoName: string; readonly client: Pierre } | null {
  return orgId === null || orgId === '' || !codeStorageConfigured(env)
    ? null
    : { repoName: scratchRepoName(orgId, runId), client: codeStorageClient(env) }
}
