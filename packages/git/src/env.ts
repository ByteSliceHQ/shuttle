import type { GitAccess, GithubPeople } from './access'
import type { CodeStorageAccess } from './codestorage/access'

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
   * `keyCodeStorageAccess` and Shuttle's own app's mirrors, never when `CODE_STORAGE` is set.
   */
  readonly PIERRE_ORG?: string
  readonly PIERRE_PRIVATE_KEY?: string
  /**
   * The host's own Git and GitHub access. When set, repository tokens come from it and the
   * GitHub App settings above are not used for them. See `access.ts`.
   */
  readonly GIT_ACCESS?: GitAccess
  /**
   * The host's own Code Storage access: tokens for a repository's `store`, by purpose. When unset,
   * tokens are signed with `PIERRE_ORG` and `PIERRE_PRIVATE_KEY` when both are set. See
   * `codestorage/access.ts`.
   */
  readonly CODE_STORAGE?: CodeStorageAccess
  /**
   * The GitHub tokens of the host's own people, for a pull request someone opens in their own
   * name. Unset: every pull request is opened by the App. See `access.ts`.
   */
  readonly GITHUB_PEOPLE?: GithubPeople
}
