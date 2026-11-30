import type { RepoRef } from '@shuttle/core/repo-ref'

/**
 * A GitHub repository as a test hands it to a session: id and directory are its name, unless the
 * test says otherwise.
 */
export function githubRepo(owner: string, name: string, overrides: Partial<RepoRef> = {}): RepoRef {
  return {
    id: name,
    dir: name,
    label: `${owner}/${name}`,
    defaultBranch: 'main',
    private: true,
    origin: { kind: 'github', owner, name, repositoryId: null, installationId: 1 },
    store: null,
    hostRef: null,
    ...overrides,
  }
}
