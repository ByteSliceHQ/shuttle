import type { JsonValue } from '@swirls/looms/core'

/** What a session is started with. */
export interface StartRequest {
  /** The name of the team the session runs on, as the deployment's host declared it. */
  readonly team: string
  /** The session's first message. */
  readonly goal: string
  /** The folder it starts in, as {@link Deployment.folder} answered. */
  readonly folderId: string
}

/**
 * Where a session stands, read the way the app reads it:
 *
 * - `working`: agents are at work, or the session has not begun yet.
 * - `quiet`: it has done what it was asked and waits for the next message.
 * - `asking`: it waits on a person. A `question` is answered in words; a `decision` is a pull
 *   request or review it proposes, which an eval never approves.
 * - `failed`: it stopped on an error.
 */
export type Standing =
  | { readonly state: 'working' }
  | { readonly state: 'quiet' }
  | {
      readonly state: 'asking'
      readonly kind: 'question' | 'decision'
      /** Null when the session does not say which approval it waits on. */
      readonly approvalId: string | null
      readonly title: string
    }
  | { readonly state: 'failed'; readonly error: string | null }

export interface SessionReading {
  /** The team the session was started on. Null while it has not begun, or when it does not say. */
  readonly team: string | null
  readonly standing: Standing
}

/** One event of a session's log. */
export interface SessionEvent {
  readonly seq: number
  /** When it was recorded, in epoch milliseconds. */
  readonly ts: number
  readonly type: string
  readonly threadId: string | null
  readonly payload: JsonValue
}

/** One repository in a session's workspace. */
export interface Repository {
  /** Its directory in the session's worktree. */
  readonly dir: string
  /** Every file in it, relative to the repository, leaving out what git ignores. */
  readonly files: readonly string[]
  /** The files that differ from where the session started: edited, added or removed. */
  readonly changed: readonly string[]
  /**
   * Whether the session's worktree of it is in place. Before an agent first works in the session
   * there is none, and a file written then would stand where the worktree was to go.
   */
  readonly worktree: boolean
}

export interface CommandResult {
  readonly exitCode: number
  /** What the command printed, cut to its end when it is long. */
  readonly output: string
}

export interface CommandOptions {
  /** The repository directory the command runs in. */
  readonly dir: string
  readonly timeoutMs: number
}

/**
 * The deployment could not do what the harness asked of it: a request refused, a sandbox that
 * would not answer, a response that is not what the API promises. A run it happens in says
 * nothing about the team, so the run is marked invalid.
 */
export class DeploymentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DeploymentError'
  }
}

/**
 * Everything the harness does to a Shuttle deployment. `httpDeployment` is the one that ships: it
 * drives a deployment over the API a browser uses. A host that embeds the engine can supply its
 * own, over `startHeadlessSession` and its own sandbox access.
 *
 * Every method throws {@link DeploymentError} when the deployment fails it.
 */
export interface Deployment {
  /** The names of the teams a session can be started on. Null when the deployment does not say. */
  readonly offeredTeams: () => Promise<readonly string[] | null>
  /**
   * The cheapest model the deployment offers, for runs that name none. Null when it does not say
   * what its models cost.
   */
  readonly cheapestModel: () => Promise<string | null>
  /**
   * The id of the folder sessions start in: the one `named` by id or by name, or with null a
   * folder with no repository linked.
   */
  readonly folder: (named: string | null) => Promise<string>
  /** Starts a session and answers with its id. */
  readonly start: (request: StartRequest) => Promise<string>
  readonly session: (sessionId: string) => Promise<SessionReading>
  /** The session's events after `afterSeq`, oldest first. */
  readonly events: (sessionId: string, afterSeq: number) => Promise<readonly SessionEvent[]>
  /** Sends a person's message into the session. */
  readonly say: (sessionId: string, text: string) => Promise<void>
  /** Answers a question the session asked: in words, or with null to leave it to the agent. */
  readonly answer: (sessionId: string, approvalId: string, text: string | null) => Promise<void>
  /** Has the session's later model turns run on `model`. */
  readonly setModel: (sessionId: string, model: string) => Promise<void>
  readonly repositories: (sessionId: string) => Promise<readonly Repository[]>
  /** The text of `<repository directory>/<path>`. Null when there is no such file. */
  readonly readFile: (sessionId: string, path: string) => Promise<string | null>
  /** Writes `<repository directory>/<path>`. Refused while agents are working. */
  readonly writeFile: (sessionId: string, path: string, content: string) => Promise<void>
  /** Runs a shell command in the session's sandbox and answers when it has exited. */
  readonly exec: (
    sessionId: string,
    command: string,
    options: CommandOptions,
  ) => Promise<CommandResult>
  /** Stops whatever the session is doing. */
  readonly stop: (sessionId: string) => Promise<void>
}
