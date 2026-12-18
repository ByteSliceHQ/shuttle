import { defineModule } from '@swirls/looms/core'

import { workspaceDefinition } from './definitions'
import { sessionTabs, workspaceTree } from './projections'
import { workspaceModule } from './scope'
import {
  archiveFolder,
  archiveSession,
  closeTab,
  connectGithub,
  createFolder,
  disconnectGithub,
  linkRepo,
  listSession,
  openTab,
  renameFolder,
  renameSession,
  reorderFolders,
  reorderTabs,
  reportActivity,
  restoreFolder,
  restoreSession,
  requestSession,
  retargetTab,
  setFolderAutoReview,
  shareSession,
  unlinkRepo,
  unlistSession,
} from './signals'
import { createWorkspaceThread, type WorkspaceThreadOptions } from './thread'

export function workspace(options: WorkspaceThreadOptions = {}) {
  return defineModule(workspaceModule, () => ({
    definitions: [workspaceDefinition],
    threads: {
      'shuttle-workspace': createWorkspaceThread(options),
    },
    projections: {
      workspaceTree,
      sessionTabs,
    },
    signals: {
      createFolder,
      renameFolder,
      archiveFolder,
      restoreFolder,
      reorderFolders,
      connectGithub,
      disconnectGithub,
      linkRepo,
      unlinkRepo,
      listSession,
      unlistSession,
      requestSession,
      renameSession,
      archiveSession,
      restoreSession,
      shareSession,
      reportActivity,
      openTab,
      closeTab,
      reorderTabs,
      retargetTab,
      setFolderAutoReview,
    },
  }))
}

export {
  archiveFolder,
  archiveSession,
  closeTab,
  connectGithub,
  createFolder,
  disconnectGithub,
  linkRepo,
  listSession,
  openTab,
  renameFolder,
  renameSession,
  reorderFolders,
  reorderTabs,
  reportActivity,
  restoreFolder,
  restoreSession,
  requestSession,
  retargetTab,
  sessionTabs,
  setFolderAutoReview,
  shareSession,
  unlinkRepo,
  unlistSession,
  workspaceDefinition,
  workspaceTree,
}
export type {
  GithubInstallation,
  WorkspaceFolder,
  WorkspaceSession,
  WorkspaceState,
} from './thread'
export type { RepoRef, SessionActivity, ArtifactTabKind } from './scope'
export type { ArtifactTab, SessionTabSet, SessionTabsState } from './projections'
