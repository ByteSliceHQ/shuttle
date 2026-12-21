import { Schema } from 'effect'

import { PlanItemSchema } from '@shuttle/core/session-progress'

import { AttachmentRefSchema } from '../session/scope'
import {
  ChangeBranchesSchema,
  RepoRefSchema,
  SessionActivitySchema,
  SessionEnvironmentSchema,
  TabKindSchema,
  workspaceModule,
} from './scope'

const LessonSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  scope: Schema.optional(Schema.String),
})

const GithubAccountSchema = Schema.Struct({
  login: Schema.String,
  type: Schema.String,
  avatarUrl: Schema.String,
})

/** Matches the sidebar's inline input `maxLength`. */
const DisplayNameSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120))

export const createFolder = workspaceModule.signal({
  description: 'Create a workspace folder.',
  input: Schema.Struct({
    folderId: Schema.String,
    name: DisplayNameSchema,
    createdAt: Schema.Finite,
  }),
  build: (input) =>
    workspaceModule.input('folder.created', input, {
      idempotencyKey: `workspace-folder:${input.folderId}`,
    }),
})

export const renameFolder = workspaceModule.signal({
  description: 'Rename a workspace folder.',
  input: Schema.Struct({
    folderId: Schema.String,
    name: DisplayNameSchema,
  }),
  build: (input) => workspaceModule.input('folder.renamed', input),
})

export const archiveFolder = workspaceModule.signal({
  description: 'Archive a workspace folder.',
  input: Schema.Struct({
    folderId: Schema.String,
  }),
  build: (input) => workspaceModule.input('folder.archived', input),
})

export const restoreFolder = workspaceModule.signal({
  description: 'Restore an archived workspace folder.',
  input: Schema.Struct({
    folderId: Schema.String,
  }),
  build: (input) => workspaceModule.input('folder.restored', input),
})

export const reorderFolders = workspaceModule.signal({
  description: 'Reorder workspace folders.',
  input: Schema.Struct({
    folderIds: Schema.Array(Schema.String),
  }),
  build: (input) => workspaceModule.input('folder.reordered', input),
})

export const connectGithub = workspaceModule.signal({
  description: 'Record a connected GitHub App installation.',
  input: Schema.Struct({
    installationId: Schema.Finite,
    account: GithubAccountSchema,
  }),
  // No idempotency key: a run remembers every key it has taken, so an account that was
  // disconnected could never be connected again. Connecting one twice changes nothing.
  build: (input) => workspaceModule.input('github.connected', input),
})

export const disconnectGithub = workspaceModule.signal({
  description: 'Disconnect a GitHub App installation.',
  input: Schema.Struct({
    installationId: Schema.Finite,
  }),
  build: (input) => workspaceModule.input('github.disconnected', input),
})

export const linkRepo = workspaceModule.signal({
  description: 'Link a repository to a folder.',
  input: Schema.Struct({
    folderId: Schema.String,
    repo: RepoRefSchema,
  }),
  // No idempotency key, for the same reason as `connectGithub`: a repository that was unlinked
  // has to be linkable again. Linking one a folder already has puts the new record in its place.
  build: (input) => workspaceModule.input('repo.linked', input),
})

export const unlinkRepo = workspaceModule.signal({
  description: 'Unlink a repository from a folder, by its id.',
  input: Schema.Struct({
    folderId: Schema.String,
    repoId: Schema.String,
  }),
  build: (input) => workspaceModule.input('repo.unlinked', input),
})

export const requestSession = workspaceModule.signal({
  description: 'Request a coding or review session launch inside a folder.',
  input: Schema.Struct({
    runId: Schema.String,
    folderId: Schema.String,
    goal: Schema.String,
    attachments: Schema.optional(Schema.Array(AttachmentRefSchema)),
    lessons: Schema.Array(LessonSchema),
    playbookVersion: Schema.Finite,
    playbookRunId: Schema.NullOr(Schema.String),
    definitionName: Schema.optional(Schema.String),
    ownerId: Schema.optional(Schema.String),
    repos: Schema.optional(Schema.Array(RepoRefSchema)),
    pull: Schema.optional(
      Schema.Struct({
        /** The `RepoRef` id of the pull request's repository. */
        repo: Schema.optional(Schema.String),
        fullName: Schema.String,
        number: Schema.Finite,
        headSha: Schema.String,
        baseSha: Schema.String,
      }),
    ),
    hostMetadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    /** The name of the team the session runs on. Left out: the host's default team. */
    team: Schema.optional(Schema.String),
    baseShas: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    environment: Schema.optional(SessionEnvironmentSchema),
    changeBranches: Schema.optional(ChangeBranchesSchema),
    /** The plan the host laid out for the session. Left out: none. */
    plan: Schema.optional(Schema.Array(PlanItemSchema)),
  }),
  build: (input) =>
    workspaceModule.input('session.requested', input, {
      idempotencyKey: `workspace-session:${input.runId}`,
    }),
})

export const setFolderAutoReview = workspaceModule.signal({
  description: 'Set automatic pull-request review mode for a folder.',
  input: Schema.Struct({
    folderId: Schema.String,
    autoReview: Schema.Union([
      Schema.Literal('off'),
      Schema.Literal('others'),
      Schema.Literal('all'),
    ]),
  }),
  build: (input) => workspaceModule.input('folder.auto_review.set', input),
})

export const renameSession = workspaceModule.signal({
  description: 'Rename a coding session in the sidebar.',
  input: Schema.Struct({
    runId: Schema.String,
    title: DisplayNameSchema,
  }),
  build: (input) => workspaceModule.input('session.renamed', input),
})

export const shareSession = workspaceModule.signal({
  description: 'Record who else may open a session. Sent by the Worker after it checks them.',
  input: Schema.Struct({
    runId: Schema.String,
    memberIds: Schema.Array(Schema.String),
  }),
  build: (input) => workspaceModule.input('session.shared', input),
})

export const listSession = workspaceModule.signal({
  description: 'Start listing an existing session in this workspace. Sent by the Worker.',
  input: Schema.Struct({
    runId: Schema.String,
    folderId: Schema.String,
    goal: Schema.String,
    title: Schema.String,
    status: Schema.String,
    activity: SessionActivitySchema,
    createdAt: Schema.Finite,
    updatedAt: Schema.Finite,
    archived: Schema.Boolean,
    ownerId: Schema.NullOr(Schema.String),
    memberIds: Schema.Array(Schema.String),
  }),
  build: (input) => workspaceModule.input('session.listed', input),
})

export const unlistSession = workspaceModule.signal({
  description: 'Stop listing a session in this workspace. Sent by the Worker.',
  input: Schema.Struct({
    runId: Schema.String,
  }),
  build: (input) => workspaceModule.input('session.unlisted', input),
})

export const archiveSession = workspaceModule.signal({
  description: 'Archive a coding session in the sidebar.',
  input: Schema.Struct({
    runId: Schema.String,
  }),
  build: (input) => workspaceModule.input('session.archived', input),
})

export const restoreSession = workspaceModule.signal({
  description: 'Restore an archived coding session in the sidebar.',
  input: Schema.Struct({
    runId: Schema.String,
  }),
  build: (input) => workspaceModule.input('session.restored', input),
})

export const reportActivity = workspaceModule.signal({
  description: 'Report live activity for a coding session.',
  input: Schema.Struct({
    runId: Schema.String,
    activity: SessionActivitySchema,
    at: Schema.Finite,
    seq: Schema.optional(Schema.Finite),
  }),
  build: (input) => workspaceModule.input('session.activity', input),
})

export const openTab = workspaceModule.signal({
  description: 'Open an artifact tab for a coding session.',
  input: Schema.Struct({
    runId: Schema.String,
    tabId: Schema.String,
    kind: TabKindSchema,
    title: Schema.String,
    target: Schema.String,
    at: Schema.Finite,
  }),
  // The reducer already ignores an open tab. A lifetime idempotency key would also discard
  // a later reopen after it was closed (singletons deliberately reuse the same tab id).
  build: (input) => workspaceModule.input('tab.opened', input),
})

export const closeTab = workspaceModule.signal({
  description: 'Close an artifact tab for a coding session.',
  input: Schema.Struct({
    runId: Schema.String,
    tabId: Schema.String,
  }),
  build: (input) => workspaceModule.input('tab.closed', input),
})

export const reorderTabs = workspaceModule.signal({
  description: 'Reorder artifact tabs for a coding session.',
  input: Schema.Struct({
    runId: Schema.String,
    tabIds: Schema.Array(Schema.String),
  }),
  build: (input) => workspaceModule.input('tab.reordered', input),
})

export const retargetTab = workspaceModule.signal({
  description: 'Update an artifact tab title or target.',
  input: Schema.Struct({
    runId: Schema.String,
    tabId: Schema.String,
    title: Schema.String,
    target: Schema.String,
  }),
  build: (input) => workspaceModule.input('tab.retargeted', input),
})
