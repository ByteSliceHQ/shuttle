import { Schema } from 'effect'
import { z } from 'zod'

import { RunStateSchema, type JsonValue } from '@swirls/looms/core'

import { sessionOutcome } from '../../src/headless/outcome'
import {
  DeploymentError,
  type Deployment,
  type SessionEvent,
  type SessionReading,
  type Standing,
} from './deployment'
import { runInTerminal, type TerminalSocket } from './terminal'

/** `fetch`, as much of it as the harness uses. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** Opens a session's terminal. Rejects with `DeploymentError` when there is none to open. */
export type Connect = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => Promise<TerminalSocket>

export interface HttpDeploymentOptions {
  /** The origin the deployment's web app and API answer on: `http://127.0.0.1:5180`. */
  readonly baseUrl: string
  /** Sent with every request: the sign-in the sessions are started under. */
  readonly headers: Readonly<Record<string, string>>
  readonly fetch?: Fetch
  readonly connect?: Connect
}

const Folders = z.object({
  tree: z
    .object({
      folderOrder: z.array(z.string()),
      folders: z.record(
        z.string(),
        z.object({
          folderId: z.string(),
          name: z.string(),
          archived: z.boolean(),
          repos: z.array(z.json()).default([]),
        }),
      ),
    })
    .nullable(),
})

const Started = z.object({ runId: z.string() })

/** An agent the session itself started, not a helper one of them recruited. */
const Lead = z.object({ childThreadId: z.string(), role: z.literal('lead') })
const Teams = z.object({ teams: z.array(z.object({ name: z.string() })) })
const StartInput = z.object({ team: z.string().optional() })

const Events = z.object({
  events: z.array(
    z.object({
      seq: z.number(),
      ts: z.number(),
      type: z.string(),
      threadId: z.string().nullable(),
      payload: z.json(),
    }),
  ),
})

const Workspace = z.object({
  repos: z.array(
    z.object({
      name: z.string(),
      files: z.array(z.string()),
      changes: z.array(z.object({ path: z.string() })).default([]),
      /** The commit the worktree is on. Null while the session has no worktree. */
      head: z.object({ sha: z.string() }).nullable().default(null),
    }),
  ),
})

const FileBody = z.object({ content: z.string().nullable() })
const Refusal = z.object({ message: z.string() })
const Anything = z.json()

const decodeRun = Schema.decodeUnknownSync(Schema.Struct({ state: RunStateSchema }))

const SocketData = z.union([z.string(), z.instanceof(ArrayBuffer)])

/** How many events are asked for at a time. */
const PAGE = 1000

/** A WebSocket constructor that sends request headers, as Bun's does. */
interface HeaderSocket {
  new (url: string, options: { readonly headers: Readonly<Record<string, string>> }): WebSocket
}

// oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- SAFETY: this script runs under Bun, whose WebSocket constructor takes `{ headers }` (`Bun.WebSocketOptions`); this package is checked with a Worker's types, whose WebSocket hides that overload.
const BunSocket = WebSocket as unknown as HeaderSocket

/** A session's terminal over a WebSocket, as Bun opens one: with the sign-in on the request. */
export const openTerminal: Connect = (url, headers) =>
  new Promise<TerminalSocket>((resolve, reject) => {
    const socket = new BunSocket(url, { headers })
    const decoder = new TextDecoder()
    let onData: ((text: string) => void) | null = null
    let onClose: (() => void) | null = null
    let waiting = ''
    let closed = false

    socket.binaryType = 'arraybuffer'

    socket.addEventListener('message', (event) => {
      const data = SocketData.safeParse(event.data)

      if (!data.success) {
        return
      }

      const text =
        data.data instanceof ArrayBuffer ? decoder.decode(data.data, { stream: true }) : data.data

      if (onData === null) {
        waiting += text
      } else {
        onData(text)
      }
    })

    socket.addEventListener('close', () => {
      closed = true
      onClose?.()
    })

    socket.addEventListener('error', () => {
      reject(new DeploymentError('the sandbox terminal could not be opened'))
    })

    socket.addEventListener('open', () => {
      resolve({
        send: (text) => {
          socket.send(text)
        },
        close: () => {
          socket.close()
        },
        onData: (listener) => {
          onData = listener

          if (waiting !== '') {
            listener(waiting)
            waiting = ''
          }
        },
        onClose: (listener) => {
          onClose = listener

          if (closed) {
            listener()
          }
        },
      })
    })
  })

/** The run's state in what `path` answered. */
function stateOf(path: string, body: JsonValue) {
  try {
    return decodeRun(body).state
  } catch {
    throw new DeploymentError(`${path} did not answer with a run`)
  }
}

function standingOf(outcome: ReturnType<typeof sessionOutcome>): Standing {
  switch (outcome.state) {
    case 'working':
      return { state: 'working' }

    case 'completed':
      return { state: 'quiet' }

    case 'blocked':
      return {
        state: 'asking',
        kind: outcome.question.kind === 'question' ? 'question' : 'decision',
        approvalId: outcome.question.approvalId,
        title: outcome.question.title,
      }

    case 'failed':
      return { state: 'failed', error: outcome.error }

    default: {
      const exhaustive: never = outcome
      return exhaustive
    }
  }
}

const session = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`
const run = (sessionId: string) => `/runs/${encodeURIComponent(sessionId)}`

/** Why the deployment refused, in its own words when it gave any. */
async function refusal(method: string, path: string, response: Response): Promise<DeploymentError> {
  const said = Refusal.safeParse(await response.json().catch(() => null))

  return new DeploymentError(
    `${method} ${path} answered ${response.status}${said.success ? `: ${said.data.message}` : ''}`,
  )
}

async function decode<T>(schema: z.ZodType<T>, path: string, response: Response): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => null))

  if (!parsed.success) {
    throw new DeploymentError(`${path} did not answer the way the API says it does`)
  }

  return parsed.data
}

/**
 * A Shuttle deployment, driven over the API its own web app uses: a session is started in a
 * folder, spoken to, read from its run's log and its sandbox routes, and its shell is the
 * terminal a person opens. Nothing here is a route made for evals, so a session goes the way a
 * person's does.
 */
export function httpDeployment(options: HttpDeploymentOptions): Deployment {
  const { baseUrl, headers } = options
  const send: Fetch = options.fetch ?? ((url, init) => fetch(url, init))
  const connect = options.connect ?? openTerminal

  const call = async (method: string, path: string, body?: JsonValue): Promise<Response> => {
    try {
      return await send(`${baseUrl}${path}`, {
        method,
        headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch (cause) {
      throw new DeploymentError(
        `${method} ${path} could not be sent: ${cause instanceof Error ? cause.message : 'no reason given'}`,
      )
    }
  }

  const ask = async <T>(
    schema: z.ZodType<T>,
    method: string,
    path: string,
    body?: JsonValue,
  ): Promise<T> => {
    const response = await call(method, path, body)

    if (!response.ok) {
      throw await refusal(method, path, response)
    }

    return decode(schema, path, response)
  }

  const reading = async (sessionId: string): Promise<SessionReading> => {
    const path = run(sessionId)
    const response = await call('GET', path)

    // Asked for before its workspace has launched it: a session that has not begun.
    if (response.status === 404) {
      return { team: null, standing: { state: 'working' } }
    }

    if (!response.ok) {
      throw await refusal('GET', path, response)
    }

    const state = stateOf(path, await decode(Anything, path, response))
    const input = StartInput.safeParse(state.startIdentity?.input)
    const standing = standingOf(sessionOutcome(state))

    return {
      team: input.success ? (input.data.team ?? null) : null,
      // A run that failed before its session had a thread to say so on.
      standing:
        state.status === 'failed' && standing.state === 'working'
          ? { state: 'failed', error: null }
          : standing,
    }
  }

  const eventsAfter = async (sessionId: string, afterSeq: number): Promise<SessionEvent[]> => {
    const found: SessionEvent[] = []
    let from = afterSeq + 1

    for (;;) {
      const path = `${run(sessionId)}/events?fromSeq=${from}&limit=${PAGE}`
      const response = await call('GET', path)

      if (response.status === 404) {
        return found
      }

      if (!response.ok) {
        throw await refusal('GET', path, response)
      }

      const page = (await decode(Events, path, response)).events
      const last = page.at(-1)

      found.push(...page.filter((event) => event.seq > afterSeq))

      if (last === undefined || page.length < PAGE) {
        return found
      }

      from = last.seq + 1
    }
  }

  return {
    offeredTeams: async () => {
      const response = await call('GET', '/workspace/teams')
      const teams = response.ok ? Teams.safeParse(await response.json().catch(() => null)) : null

      return teams?.success === true ? teams.data.teams.map((team) => team.name) : null
    },

    // The API names models and says nothing of what they cost.
    cheapestModel: () => Promise.resolve(null),

    folder: async (named) => {
      const { tree } = await ask(Folders, 'GET', '/workspace')
      const folders = Object.values(tree?.folders ?? {}).filter((folder) => !folder.archived)

      if (named !== null) {
        const folder = folders.find((entry) => entry.folderId === named || entry.name === named)

        if (folder === undefined) {
          throw new DeploymentError(`the deployment has no folder called "${named}"`)
        }

        return folder.folderId
      }

      const order = tree?.folderOrder ?? []

      const empty = folders
        .filter((folder) => folder.repos.length === 0)
        .toSorted((a, b) => order.indexOf(a.folderId) - order.indexOf(b.folderId))[0]

      if (empty === undefined) {
        throw new DeploymentError(
          'the deployment has no folder without a repository: make an empty one in the app, or name one with --folder',
        )
      }

      return empty.folderId
    },

    start: async (request) =>
      (
        await ask(Started, 'POST', '/workspace/sessions', {
          folderId: request.folderId,
          goal: request.goal,
          team: request.team,
        })
      ).runId,

    session: reading,
    events: eventsAfter,

    say: async (sessionId, text) => {
      await ask(Anything, 'POST', `${session(sessionId)}/say`, {
        messageId: crypto.randomUUID(),
        text,
      })
    },

    answer: async (sessionId, approvalId, text) => {
      await ask(Anything, 'POST', `${run(sessionId)}/signals/approval/decision`, {
        input: {
          approvalId,
          choice:
            text === null
              ? { actionId: 'defer', outcome: 'reject' }
              : { actionId: 'answer', outcome: 'approve', payload: { answer: text } },
        },
      })
    },

    setModel: async (sessionId, model) => {
      await ask(Anything, 'PUT', `${session(sessionId)}/llm-model`, { model })
    },

    repositories: async (sessionId) =>
      (await ask(Workspace, 'GET', `${session(sessionId)}/sandbox/workspace`)).repos.map(
        (repo) => ({
          dir: repo.name,
          files: repo.files,
          changed: repo.changes.map((change) => change.path),
          worktree: repo.head !== null,
        }),
      ),

    readFile: async (sessionId, path) => {
      const at = `${session(sessionId)}/sandbox/file?path=${encodeURIComponent(path)}`
      const response = await call('GET', at)

      if (response.status === 404) {
        return null
      }

      if (!response.ok) {
        throw await refusal('GET', at, response)
      }

      return (await decode(FileBody, at, response)).content
    },

    writeFile: async (sessionId, path, content) => {
      await ask(Anything, 'POST', `${session(sessionId)}/sandbox/write`, { path, content })
    },

    exec: async (sessionId, command, { dir, timeoutMs }) => {
      const url = `${baseUrl.replace(/^http/, 'ws')}${session(sessionId)}/sandbox/terminal?cols=200&rows=50`

      return runInTerminal(await connect(url, headers), {
        command,
        dir,
        timeoutMs,
        nonce: crypto.randomUUID().replaceAll('-', ''),
      })
    },

    // Each agent the session started for the person. A stopped lead's helpers stop with it.
    stop: async (sessionId) => {
      for (const event of await eventsAfter(sessionId, 0)) {
        const spawned =
          event.type === 'shuttle.agent.spawned' ? Lead.safeParse(event.payload) : null

        if (spawned?.success === true) {
          await ask(Anything, 'POST', `${session(sessionId)}/stop`, {
            threadId: spawned.data.childThreadId,
          })
        }
      }
    },
  }
}
