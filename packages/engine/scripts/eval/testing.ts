import type { JsonValue } from '@swirls/looms/core'

import {
  DeploymentError,
  type CommandResult,
  type Deployment,
  type SessionEvent,
  type Standing,
} from './deployment'
import { DEFAULT_SETTINGS, type Clock, type RunSettings } from './run'

/** A clock a test owns: sleeping moves it, and nothing waits. */
export function virtualClock(): Clock & { readonly advance: (ms: number) => void } {
  let now = 1_700_000_000_000

  return {
    now: () => now,
    sleep: (ms) => {
      now += ms

      return Promise.resolve()
    },
    advance: (ms) => {
      now += ms
    },
  }
}

/** Settings for a test: the shipped ones, on a clock that does not wait. */
export function testSettings(clock: Clock, over: Partial<RunSettings> = {}): RunSettings {
  return { ...DEFAULT_SETTINGS, clock, ...over }
}

/** What a scripted agent does when it is spoken to. */
export interface Turn {
  /** Files it writes, by path in the repository. Null removes one. */
  readonly edits?: Readonly<Record<string, string | null>>
  /** What it says to the person. */
  readonly reply?: string
  /** Agents it starts under itself. */
  readonly helpers?: number
  readonly tokens?: { readonly input: number; readonly output: number }
  /** How long it works, on the test's clock. */
  readonly takesMs?: number
  /** It asks the person this and waits. */
  readonly asks?: string
  /** It proposes a pull request and waits on the decision. */
  readonly proposesPullRequest?: boolean
  /** Its model call fails and the thread with it. */
  readonly modelError?: string
  /** The whole session fails. */
  readonly sessionError?: string
  /** It never finishes. */
  readonly hangs?: boolean
}

/** How a team behaves on the fake: what it does with each thing a person sends it. */
export type Script = (said: string, session: FakeSession) => Turn

export interface FakeSession {
  readonly id: string
  readonly team: string
  /** Everything said to it, the first message included. */
  readonly heard: string[]
  readonly files: Map<string, string>
  /** The files its agents have written or removed. */
  readonly changed: Set<string>
  readonly events: SessionEvent[]
  standing: Standing
  /** When the turn in hand finishes. Null when none is. */
  busyUntil: number | null
  model: string | null
  /** The model each turn ran on. */
  readonly turnModels: (string | null)[]
  stopped: boolean
  readonly commands: string[]
  after: (() => void) | null
  /** When the turn being finished ended. Null outside that moment. */
  finishing: number | null
}

export interface FakeOptions {
  readonly clock: Clock
  /** Each team's behaviour, by name. */
  readonly teams: Readonly<Record<string, Script>>
  /** What a command answers. Left out, every command exits 0. */
  readonly exec?: (command: string, session: FakeSession) => CommandResult
  /** Whether a session's worktree is in place. Left out, it always is. */
  readonly worktree?: (session: FakeSession) => boolean
  /** Makes the sandbox fail: every command throws. */
  readonly sandboxDown?: boolean
  /** The team the deployment starts whatever is asked for, as one that ignores the field would. */
  readonly ignoresTeam?: string
  /** Whether the deployment lists its teams. */
  readonly listsTeams?: boolean
}

export interface FakeDeployment extends Deployment {
  readonly sessions: readonly FakeSession[]
}

/** The repository directory every fake session has. */
const DIR = 'demo'

const ROOT = 'thread_root'
const LEAD = 'thread_lead'

/**
 * A deployment in memory: sessions whose agents follow a script, with a log shaped like a real
 * run's. It refuses what a real one refuses (a write while agents work) so the harness is held
 * to the same order of steps.
 */
export function fakeDeployment(options: FakeOptions): FakeDeployment {
  const { clock } = options
  const sessions: FakeSession[] = []

  const find = (sessionId: string) => {
    const session = sessions.find((entry) => entry.id === sessionId)

    if (session === undefined) {
      throw new DeploymentError(`there is no session ${sessionId}`)
    }

    return session
  }

  const emit = (
    session: FakeSession,
    type: string,
    threadId: string | null,
    payload: JsonValue,
  ) => {
    session.events.push({
      seq: session.events.length + 1,
      // What a finished turn leaves is dated when it finished, not when it was next looked at.
      ts: session.finishing ?? clock.now(),
      type,
      threadId,
      payload,
    })
  }

  /** Brings a session up to the clock: a turn whose time has passed is finished. */
  const settle = (session: FakeSession) => {
    if (session.busyUntil !== null && clock.now() >= session.busyUntil && !session.stopped) {
      session.finishing = session.busyUntil
      session.busyUntil = null
      session.after?.()
      session.after = null
      session.finishing = null
    }
  }

  const hear = (session: FakeSession, said: string) => {
    const script = options.teams[session.team]

    if (script === undefined) {
      throw new DeploymentError(`the fake has no team "${session.team}"`)
    }

    session.heard.push(said)

    const turn = script(said, session)
    const turnNumber = session.turnModels.length + 1

    session.turnModels.push(session.model)
    session.standing = { state: 'working' }
    emit(session, 'shuttle.user.said', ROOT, { text: said })
    emit(session, 'agent.turn.started', LEAD, { turn: turnNumber })

    if (turn.hangs === true) {
      session.busyUntil = Number.POSITIVE_INFINITY

      return
    }

    session.busyUntil = clock.now() + (turn.takesMs ?? 1000)

    session.after = () => {
      if (turn.sessionError !== undefined) {
        session.standing = { state: 'failed', error: turn.sessionError }

        return
      }

      if (turn.modelError !== undefined) {
        emit(session, 'agent.turn.retrying', LEAD, { attempt: 1, error: turn.modelError })
        emit(session, 'runtime.thread.failed', LEAD, { threadId: LEAD, error: turn.modelError })
        session.standing = { state: 'quiet' }

        return
      }

      for (let helper = 0; helper < (turn.helpers ?? 0); helper += 1) {
        emit(session, 'runtime.thread.started', `thread_helper_${session.events.length}`, {
          threadId: `thread_helper_${session.events.length}`,
          kind: 'agent',
          parentThreadId: LEAD,
        })
      }

      for (const [path, content] of Object.entries(turn.edits ?? {})) {
        if (content === null) {
          session.files.delete(path)
        } else {
          session.files.set(path, content)
        }

        session.changed.add(path)
        emit(session, 'agent.tool.result', LEAD, { name: 'write', error: null })
      }

      emit(session, 'agent.turn.usage', LEAD, {
        turn: turnNumber,
        input: turn.tokens?.input ?? 1000,
        output: turn.tokens?.output ?? 100,
        model: session.model ?? 'deployment-default',
      })

      if (turn.reply !== undefined) {
        emit(session, 'agent.message', LEAD, {
          turn: turnNumber,
          message: { role: 'assistant', content: turn.reply },
        })
      }

      if (turn.proposesPullRequest === true) {
        emit(session, 'shuttle.pr.proposed', LEAD, { title: 'A change' })

        session.standing = {
          state: 'asking',
          kind: 'decision',
          approvalId: `approval_${session.events.length}`,
          title: 'Open the pull request?',
        }

        return
      }

      session.standing =
        turn.asks === undefined
          ? { state: 'quiet' }
          : {
              state: 'asking',
              kind: 'question',
              approvalId: `approval_${session.events.length}`,
              title: turn.asks,
            }
    }
  }

  const idle = (session: FakeSession) => {
    settle(session)

    return session.busyUntil === null
  }

  return {
    sessions,

    offeredTeams: () =>
      Promise.resolve(options.listsTeams === false ? null : Object.keys(options.teams)),

    cheapestModel: () => Promise.resolve(null),
    folder: (named) => Promise.resolve(named ?? 'folder_empty'),

    start: (request) => {
      const session: FakeSession = {
        id: `run_${sessions.length + 1}`,
        team: options.ignoresTeam ?? request.team,
        heard: [],
        files: new Map([['README.md', '# Shuttle workspace\n']]),
        changed: new Set(),
        events: [],
        standing: { state: 'working' },
        busyUntil: null,
        model: null,
        turnModels: [],
        stopped: false,
        commands: [],
        after: null,
        finishing: null,
      }

      sessions.push(session)

      emit(session, 'runtime.thread.started', ROOT, {
        threadId: ROOT,
        kind: 'workflow',
        parentThreadId: null,
      })

      emit(session, 'runtime.thread.started', LEAD, {
        threadId: LEAD,
        kind: 'agent',
        parentThreadId: ROOT,
      })

      hear(session, request.goal)

      return Promise.resolve(session.id)
    },

    session: (sessionId) => {
      const session = find(sessionId)

      settle(session)

      return Promise.resolve({ team: session.team, standing: session.standing })
    },

    events: (sessionId, afterSeq) => {
      const session = find(sessionId)

      settle(session)

      return Promise.resolve(session.events.filter((event) => event.seq > afterSeq))
    },

    say: (sessionId, text) => {
      const session = find(sessionId)

      settle(session)
      hear(session, text)

      return Promise.resolve()
    },

    answer: (sessionId, _approvalId, text) => {
      const session = find(sessionId)

      settle(session)
      hear(session, text ?? 'Use your judgment.')

      return Promise.resolve()
    },

    setModel: (sessionId, model) => {
      find(sessionId).model = model

      return Promise.resolve()
    },

    repositories: (sessionId) =>
      Promise.resolve([
        {
          dir: DIR,
          files: [...find(sessionId).files.keys()],
          changed: [...find(sessionId).changed],
          worktree: options.worktree?.(find(sessionId)) ?? true,
        },
      ]),

    readFile: (sessionId, path) =>
      Promise.resolve(find(sessionId).files.get(path.slice(DIR.length + 1)) ?? null),

    writeFile: (sessionId, path, content) => {
      const session = find(sessionId)

      if (!idle(session)) {
        return Promise.reject(new DeploymentError('an agent is working in this session'))
      }

      session.files.set(path.slice(DIR.length + 1), content)

      return Promise.resolve()
    },

    exec: (sessionId, command) => {
      const session = find(sessionId)

      if (options.sandboxDown === true) {
        return Promise.reject(new DeploymentError('the sandbox terminal could not be opened'))
      }

      session.commands.push(command)

      return Promise.resolve(options.exec?.(command, session) ?? { exitCode: 0, output: '' })
    },

    stop: (sessionId) => {
      const session = find(sessionId)

      session.stopped = true
      session.busyUntil = null
      session.standing = { state: 'quiet' }

      return Promise.resolve()
    },
  }
}
