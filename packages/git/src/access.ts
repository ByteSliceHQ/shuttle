import type { RepoRef } from '@shuttle/core/repo-ref'

/**
 * How Shuttle gets a credential to act on a GitHub repository: the host port for Git and GitHub
 * access.
 *
 * Every GitHub call Shuttle makes for a repository, and every clone a sandbox does, asks for a
 * token for that one repository at the access the call needs: `read` for clones, tarballs, refs
 * and pull request reads; `write` for commits, pull request writes, reviews and comments. With no
 * port supplied the token is minted from Shuttle's own GitHub App (`GITHUB_APP_ID` and
 * `GITHUB_APP_PRIVATE_KEY`), narrowed to the repository. A host that already brokers GitHub
 * access, with its own App or its own tokens, supplies a `GitAccess` and Shuttle never sees an
 * App key.
 */
export type RepoAccessLevel = 'read' | 'write'

/** What a repository token is asked for with. */
export interface RepoTokenRequest {
  /** The run that needs the token. */
  readonly runId: string
  /** The repository: `repo.origin.kind` is `github`. */
  readonly repo: RepoRef
  readonly access: RepoAccessLevel
}

export interface GitAccess {
  /**
   * A token for one GitHub repository (`repo.origin.kind === 'github'`) at one access. Asked for on
   * every call and clone: never cached by Shuttle beyond one operation.
   */
  repoToken(request: RepoTokenRequest): Promise<string>
  /**
   * Installation-level calls (listing an installation's repositories) of a host's own app.
   * Absent: those calls are refused.
   */
  installationToken?(installationId: number): Promise<string>
  /**
   * A person's own token, tried when the repository token is refused: reading pull requests
   * where the App lacks scopes. Null when there is none. Never used to open a pull request:
   * that is the App, or the person who approved it (`GithubPeople`).
   */
  userToken?(): string | null
}

/**
 * The GitHub tokens of the host's own people: the host port for acting on GitHub as one of them.
 *
 * Shuttle makes a pull request's commits itself, with a repository token, so they are the App's.
 * The pull request is opened by whoever approved it, when they chose to and the host can act as
 * them here; GitHub then credits a squash merge to that person, with the App as co-author.
 * Without this port, or for someone it has no token for, the App opens the pull request.
 */
export interface GithubPeople {
  /**
   * A token that acts on GitHub as the host's user `userId`, or null when they have no GitHub
   * account connected. Asked for when it is needed and never kept by Shuttle.
   */
  tokenOf(userId: string): Promise<string | null>
}

/** A `GitAccess` that answers every repository with `token`. For tests and single-token hosts. */
export function fixedGitAccess(token: string): GitAccess {
  return {
    repoToken: async () => token,
    installationToken: async () => token,
    userToken: () => token,
  }
}
