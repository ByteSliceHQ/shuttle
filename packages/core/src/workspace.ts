import { Schema } from 'effect'

import { agentCatalog } from '@swirls/looms/agent'
import { approvalCatalog } from '@swirls/looms/approval'
import { createModuleScope, defineEventCatalog } from '@swirls/looms/core'

import { githubFullName, readRepoRef, RepoRefSchema, type RepoRef } from './repo-ref'
import { PlanItemSchema } from './session'

export {
  DEMO_REPO,
  decodeRepoRefs,
  decodeRepoRefsSync,
  findRepo,
  githubFullName,
  githubOrigin,
  isDemoRepo,
  isRepoDir,
  readRepoRef,
  repoDirOf,
  repoRefFromLegacy,
  RepoOriginSchema,
  RepoRefInvalid,
  RepoRefSchema,
  StoredRepoSchema,
  type GithubRepoOrigin,
  type RepoOrigin,
  type RepoRef,
} from './repo-ref'

const GithubAccountSchema = Schema.Struct({
  login: Schema.String,
  type: Schema.String,
  avatarUrl: Schema.String,
})

/**
 * A repository as these events carry it: a `RepoRef`, or, in events written by a release before
 * `RepoRef`, the GitHub record it replaced. New events always carry a `RepoRef`; readers turn
 * either into one with `readRepoRef`.
 */
export const PersistedRepoSchema = Schema.Union([
  RepoRefSchema,
  Schema.Struct({
    installationId: Schema.Finite,
    owner: Schema.String,
    name: Schema.String,
    fullName: Schema.String,
    defaultBranch: Schema.String,
    private: Schema.Boolean,
  }),
])

/**
 * What a session gets besides its brief: setup commands by repository id, and the environment
 * variable names a host resolves to values when a process starts. Only names and commands: no
 * value is ever carried in an event.
 */
export const SessionEnvironmentSchema = Schema.Struct({
  scope: Schema.NullOr(Schema.String),
  setup: Schema.Array(Schema.Struct({ repo: Schema.String, command: Schema.String })),
  env: Schema.Array(Schema.String),
})

export type SessionEnvironmentRecord = Schema.Schema.Type<typeof SessionEnvironmentSchema>

/** How the branches a session publishes are named: `<prefix>-<layer>`, or `<prefix>-<stack>-<layer>`. */
export const ChangeBranchesSchema = Schema.Struct({ prefix: Schema.String })

/** A file attached to a session's first message. The bytes are in the session's media store. */
const AttachmentRefSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mediaType: Schema.String,
  size: Schema.Finite,
})

const LessonSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  scope: Schema.optional(Schema.String),
})

/** The folder id of a session that has no folder: one a host started from a repository. */
export const NO_FOLDER = ''

export const SessionActivitySchema = Schema.Union([
  Schema.Literal('working'),
  Schema.Literal('needs_input'),
  Schema.Literal('idle'),
  Schema.Literal('error'),
])

export const TabKindSchema = Schema.Union([
  Schema.Literal('events'),
  Schema.Literal('files'),
  Schema.Literal('file'),
  Schema.Literal('changes'),
  Schema.Literal('terminal'),
  Schema.Literal('browser'),
  Schema.Literal('review'),
  Schema.Literal('media'),
  Schema.Literal('plan'),
  // A kind the host draws itself, named `<namespace>:<name>`. See `CustomArtifactTabKind` in
  // `@shuttle/api`, which this matches. The run keeps the tab and never looks inside it.
  Schema.TemplateLiteral([Schema.String, ':', Schema.String]).check(
    Schema.isPattern(/^[a-z][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/),
    Schema.isMaxLength(64),
  ),
])

export const workspaceCatalog = defineEventCatalog('workspace', {
  'folder.created': Schema.Struct({
    folderId: Schema.String,
    name: Schema.String,
    createdAt: Schema.Finite,
  }),
  'folder.renamed': Schema.Struct({
    folderId: Schema.String,
    name: Schema.String,
  }),
  'folder.archived': Schema.Struct({
    folderId: Schema.String,
  }),
  'folder.restored': Schema.Struct({
    folderId: Schema.String,
  }),
  'folder.reordered': Schema.Struct({
    folderIds: Schema.Array(Schema.String),
  }),
  'folder.auto_review.set': Schema.Struct({
    folderId: Schema.String,
    autoReview: Schema.Union([
      Schema.Literal('off'),
      Schema.Literal('others'),
      Schema.Literal('all'),
    ]),
  }),
  'github.connected': Schema.Struct({
    installationId: Schema.Finite,
    account: GithubAccountSchema,
  }),
  'github.disconnected': Schema.Struct({
    installationId: Schema.Finite,
  }),
  'repo.linked': Schema.Struct({
    folderId: Schema.String,
    repo: PersistedRepoSchema,
  }),
  'repo.unlinked': Schema.Struct({
    folderId: Schema.String,
    /** The `RepoRef` id of the repository. Absent in events of earlier releases. */
    repoId: Schema.optional(Schema.String),
    /** `owner/name`, as events of earlier releases named the repository. */
    fullName: Schema.optional(Schema.String),
  }),
  'session.requested': Schema.Struct({
    runId: Schema.String,
    /** `NO_FOLDER` for a session a host started from a repository, with no folder behind it. */
    folderId: Schema.String,
    goal: Schema.String,
    attachments: Schema.optional(Schema.Array(AttachmentRefSchema)),
    lessons: Schema.Array(LessonSchema),
    playbookVersion: Schema.Finite,
    playbookRunId: Schema.NullOr(Schema.String),
    definitionName: Schema.optional(Schema.String),
    /** The person who started the session. Absent when Shuttle started it. */
    ownerId: Schema.optional(Schema.String),
    /**
     * The repositories the session works on, read from its folder when it was requested. A
     * personal workspace has no folders of its own to read them from.
     */
    repos: Schema.optional(Schema.Array(PersistedRepoSchema)),
    pull: Schema.optional(
      Schema.Struct({
        /** The `RepoRef` id of the pull request's repository. Absent in earlier releases. */
        repo: Schema.optional(Schema.String),
        fullName: Schema.String,
        number: Schema.Finite,
        headSha: Schema.String,
        baseSha: Schema.String,
      }),
    ),
    /** What the host that started the session attached to it. Shuttle carries it, never reads it. */
    hostMetadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    /** The name of the team the session was asked to run on. Absent: the host's default team. */
    team: Schema.optional(Schema.String),
    /** Per `RepoRef` id, the commit the session starts from. Absent: each default branch's head. */
    baseShas: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    /** Setup commands and environment variable names. Absent: none. */
    environment: Schema.optional(SessionEnvironmentSchema),
    /** How the branches the session publishes are named. Absent: Shuttle's own naming. */
    changeBranches: Schema.optional(ChangeBranchesSchema),
    /** The plan the host laid out for the session. Absent: none until an agent writes one. */
    plan: Schema.optional(Schema.Array(PlanItemSchema)),
  }),
  /**
   * A session that already exists starts being listed in this workspace: it was shared with this
   * person, or made public. Carries the session as its previous listing showed it.
   */
  'session.listed': Schema.Struct({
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
  /** This workspace stops listing a session: it was unshared, or its visibility changed. */
  'session.unlisted': Schema.Struct({
    runId: Schema.String,
  }),
  /** The owner changed who else may open the session. `memberIds` is the whole new list. */
  'session.shared': Schema.Struct({
    runId: Schema.String,
    memberIds: Schema.Array(Schema.String),
  }),
  'session.launched': Schema.Struct({
    runId: Schema.String,
  }),
  'session.renamed': Schema.Struct({
    runId: Schema.String,
    title: Schema.String,
  }),
  'session.archived': Schema.Struct({
    runId: Schema.String,
  }),
  'session.restored': Schema.Struct({
    runId: Schema.String,
  }),
  'session.activity': Schema.Struct({
    runId: Schema.String,
    activity: SessionActivitySchema,
    at: Schema.Finite,
    seq: Schema.optional(Schema.Finite),
  }),
  'tab.opened': Schema.Struct({
    runId: Schema.String,
    tabId: Schema.String,
    kind: TabKindSchema,
    title: Schema.String,
    target: Schema.String,
    at: Schema.Finite,
  }),
  'tab.closed': Schema.Struct({
    runId: Schema.String,
    tabId: Schema.String,
  }),
  'tab.reordered': Schema.Struct({
    runId: Schema.String,
    tabIds: Schema.Array(Schema.String),
  }),
  'tab.retargeted': Schema.Struct({
    runId: Schema.String,
    tabId: Schema.String,
    title: Schema.String,
    target: Schema.String,
  }),
})

/** A repository as an event or a stored state carried it. */
export type PersistedRepo = typeof PersistedRepoSchema.Type

/**
 * The repositories of a stored list as `RepoRef`s: those of earlier releases read with
 * `repoRefFromLegacy`.
 */
export function readRepoRefs(repos: readonly PersistedRepo[]): RepoRef[] {
  return repos.flatMap((repo) => readRepoRef(repo) ?? [])
}

/**
 * Whether two repositories are the same one: the same id, or, for a link made by an earlier
 * release, the same repository on GitHub.
 */
export function sameRepo(a: RepoRef, b: RepoRef): boolean {
  const github = githubFullName(a)

  return a.id === b.id || (github !== null && github === githubFullName(b))
}

/**
 * A folder's repositories after `linked` is linked: added, or, when the folder already has it,
 * put in its place, so linking a repository again records what changed about it (its store, or
 * the id a link of an earlier release did not have).
 */
export function withLinked(repos: readonly RepoRef[], linked: RepoRef): RepoRef[] {
  return repos.some((repo) => sameRepo(repo, linked))
    ? repos.map((repo) => (sameRepo(repo, linked) ? linked : repo))
    : [...repos, linked]
}

/** Whether `repo` is the one a `repo.unlinked` event names, by id or, in older events, by name. */
export function unlinkNames(
  repo: RepoRef,
  event: { readonly repoId?: string; readonly fullName?: string },
): boolean {
  return (
    (event.repoId !== undefined && repo.id === event.repoId) ||
    (event.fullName !== undefined && githubFullName(repo) === event.fullName)
  )
}

export const workspaceModule = createModuleScope({
  namespace: 'workspace',
  protocolVersion: '1.0.0',
  description: 'Folders, GitHub installs, linked repos, and session launches.',
  events: workspaceCatalog,
  observes: [agentCatalog, approvalCatalog],
})

export type SessionActivity = 'working' | 'needs_input' | 'idle' | 'error'

export type ArtifactTabKind =
  | 'events'
  | 'files'
  | 'file'
  | 'changes'
  | 'terminal'
  | 'browser'
  | 'review'
  | 'media'
  | 'plan'
  | `${string}:${string}`

export type ArtifactTab = {
  readonly tabId: string
  readonly kind: ArtifactTabKind
  readonly title: string
  readonly target: string
  readonly openedAt: number
}
