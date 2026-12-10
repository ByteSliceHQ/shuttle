import { describe, expect, test } from 'bun:test'

import { unlinkDeletesSavedWork, type LinkedRepo } from './unlink-repo-dialog'

function linkedRepo(fullName: string, store: LinkedRepo['store']): LinkedRepo {
  const [owner = '', name = ''] = fullName.split('/')

  return {
    id: `github-${owner}--${name}`,
    dir: name,
    label: fullName,
    defaultBranch: 'main',
    private: true,
    origin: { kind: 'github', owner, name, repositoryId: null, installationId: 1 },
    store,
    hostRef: null,
  }
}

function folderOf(folderId: string, repos: LinkedRepo[]) {
  return { folderId, name: folderId, createdAt: 1, archived: false, repos }
}

describe('unlinkDeletesSavedWork', () => {
  const glue = linkedRepo('acme/glue', { repoName: 'org-o/acme--glue' })

  test('is true for the last link to a repository Shuttle keeps a copy of', () => {
    const tree = {
      folders: { f1: folderOf('f1', [glue]), f2: folderOf('f2', [linkedRepo('acme/tape', null)]) },
    }

    expect(unlinkDeletesSavedWork(tree, 'f1', glue)).toBe(true)
  })

  test('is false while another folder links it, however the name is spelled', () => {
    const tree = {
      folders: { f1: folderOf('f1', [glue]), f2: folderOf('f2', [linkedRepo('Acme/Glue', null)]) },
    }

    expect(unlinkDeletesSavedWork(tree, 'f1', glue)).toBe(false)
  })

  test('is false for a repository with no copy to delete', () => {
    const plain = linkedRepo('acme/glue', null)

    expect(unlinkDeletesSavedWork({ folders: { f1: folderOf('f1', [plain]) } }, 'f1', plain)).toBe(
      false,
    )
  })
})
