import { DEMO_REPO } from '@shuttle/core/repo-ref'

import type { ScratchStores } from '../store/port'
import {
  codeStorageClient,
  codeStorageConfigured,
  deleteScratchRepo,
  ensureScratchRepo,
  scratchRepoName,
} from './client'
import { codeStorageStore, keyCodeStorageTokens } from './store'

/**
 * Where a session with no repository of its own (the seeded demo repository) keeps its work
 * between sandboxes: a scratch repository made for that session alone with Shuttle's own Code
 * Storage key. It mirrors nothing. Null when the key is not configured; a session that belongs
 * to no organization (`orgOf` answers null) has none.
 */
export function codeStorageScratch(
  env: { readonly PIERRE_ORG?: string; readonly PIERRE_PRIVATE_KEY?: string },
  orgOf: (runId: string) => string | null,
): ScratchStores | null {
  const tokens = keyCodeStorageTokens(env)

  if (tokens === null || !codeStorageConfigured(env)) {
    return null
  }

  const store = codeStorageStore(tokens)

  const nameOf = (runId: string): string | null => {
    const org = orgOf(runId)

    return org === null || org === '' ? null : scratchRepoName(org, runId)
  }

  return {
    of(runId) {
      const repoName = nameOf(runId)

      return repoName === null ? null : { store, repo: { ...DEMO_REPO, store: { repoName } } }
    },

    async ensure(runId) {
      const repoName = nameOf(runId)

      if (repoName !== null) {
        await ensureScratchRepo(codeStorageClient(env), repoName)
      }
    },

    async delete(runId) {
      const repoName = nameOf(runId)

      if (repoName !== null) {
        await deleteScratchRepo(codeStorageClient(env), repoName)
      }
    },
  }
}
