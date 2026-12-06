import type { GitAccess, GithubPeople } from './access'
import type { ScratchStores, StoreAccess } from './store/port'

/**
 * What the Git and GitHub code reads from a host's configuration. All of it is optional: a host
 * that sets none of it can still use the parts that do not need GitHub.
 */
export interface GitEnv {
  readonly GITHUB_APP_ID?: string
  readonly GITHUB_APP_SLUG?: string
  readonly GITHUB_APP_PRIVATE_KEY?: string
  readonly GITHUB_STATE_SECRET?: string
  readonly GITHUB_WEBHOOK_SECRET?: string
  /**
   * Optional user/PAT token. Used when the GitHub App lacks `pull_requests` (and related) scopes
   * so local inbox sync still works. Reads only: a pull request is never opened with it.
   */
  readonly GITHUB_TOKEN?: string
  /**
   * Code Storage organization name and signing key: Shuttle's own. Read only by the standalone
   * store (`keyCodeStorageStore`), the scratch repositories of sessions with no repository, and
   * Shuttle's own app's mirrors; never for a repository's store when `STORE` is set.
   */
  readonly PIERRE_ORG?: string
  readonly PIERRE_PRIVATE_KEY?: string
  /**
   * The host's own Git and GitHub access. When set, repository tokens come from it and the
   * GitHub App settings above are not used for them. See `access.ts`.
   */
  readonly GIT_ACCESS?: GitAccess
  /**
   * The host's git store: remotes for a repository's `store` by purpose, reads, and publishes.
   * When unset, Shuttle's own Code Storage key is used when `PIERRE_ORG` and `PIERRE_PRIVATE_KEY`
   * are both set. See `store/port.ts`.
   */
  readonly STORE?: StoreAccess
  /**
   * Where sessions with no repository of their own keep their work. When unset, a scratch
   * repository per session on Shuttle's own Code Storage key, when it is set.
   */
  readonly SCRATCH_STORES?: ScratchStores
  /**
   * The GitHub tokens of the host's own people, for a pull request someone opens in their own
   * name. Unset: every pull request is opened by the App. See `access.ts`.
   */
  readonly GITHUB_PEOPLE?: GithubPeople
}
