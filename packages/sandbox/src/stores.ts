import { orgOfRun } from '@shuttle/api'
import { codeStorageScratch } from '@shuttle/git/codestorage/scratch'
import { keyCodeStorageStore } from '@shuttle/git/codestorage/store'
import type { ScratchStores, StoreAccess } from '@shuttle/git/store/port'

import type { SandboxEnv } from './env'

/**
 * Which git store a deployment uses: the host's (`STORE`), else Shuttle's own Code Storage key
 * when one is configured. Null when there is none, and session work then has nowhere to go.
 */
export function storeOf(env: SandboxEnv): StoreAccess | null {
  return env.STORE ?? keyCodeStorageStore(env)
}

/**
 * Where sessions with no repository of their own keep their work: the host's (`SCRATCH_STORES`),
 * else a scratch repository per session on Shuttle's own Code Storage key. Null when there is none.
 */
export function scratchOf(env: SandboxEnv): ScratchStores | null {
  return env.SCRATCH_STORES ?? codeStorageScratch(env, orgOfRun)
}
