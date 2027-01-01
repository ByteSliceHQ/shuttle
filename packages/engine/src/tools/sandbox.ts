import { z } from 'zod'

import {
  isLspDiagnosablePath,
  LSP_CLI_PATH,
  LSP_DEFAULT_WAIT_MS,
  toolDiagnostics,
  type ToolDiagnostics,
} from '@shuttle/sandbox/bridge/lsp/protocol'
import { environmentValues } from '@shuttle/sandbox/environment'
import { shellQuote } from '@shuttle/sandbox/exec-argv'
import {
  insideSessionWorktree,
  resolvePath,
  sessionWorkDir,
  worktreeFilePath,
  worktreeRoot,
  type ExecOptions,
} from '@shuttle/sandbox/workspace'
import { defineTool } from '@swirls/looms/agent'
import type { JsonValue } from '@swirls/looms/core'

import { shareSandboxFile } from '../assets/sandbox'
import type { EngineEnv } from '../env'
import { sandboxStub, type SessionSandboxStub } from '../env'
import { loomsStub } from '../looms-stub'
import { present } from '../present'
import type { SandboxBinding } from '../session/bind-sandbox'
import { readSandboxBinding, sandboxNameForSession } from '../session/bind-sandbox'
import { prepareSessionSandbox } from '../session/handoff'
import { reportLeftRunning, reportPreview } from '../session/signals'
import { idleWaitRefusal } from './idle-wait'
import {
  OPEN_PREVIEW_DESCRIPTION,
  OPEN_PREVIEW_TOOL,
  OpenPreviewInput,
  portCheckCommand,
  previewRefusal,
} from './open-preview'
import { SHARE_FILE_TOOL } from './share-file'

/** Longest a tool waits on `shuttle-lsp`: its own wait, plus starting the daemon and a server. */
const DIAGNOSTICS_TIMEOUT_MS = LSP_DEFAULT_WAIT_MS + 3000

/**
 * Longest a stop waits to hear that the sandbox stopped a command. The sandbox itself waits up to
 * five seconds for one that is only just starting.
 */
export const STOP_ANSWER_MS = 10_000

/** What `answer` answers. Rejects when that takes longer than a stop may wait. */
async function answeredInTime<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined

  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`the sandbox did not answer in ${STOP_ANSWER_MS / 1000} seconds`))
    }, STOP_ANSWER_MS)
  })

  try {
    return await Promise.race([answer, late])
  } finally {
    clearTimeout(timer)
  }
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/** Runs `run` until the turn is stopped. What it was doing in the sandbox finishes there unseen. */
async function untilAborted<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  return withAbort(signal, run, async () => 'Aborted')
}

/**
 * Runs `run`, and rejects once the turn is stopped, with what `onAbort` says came of stopping it.
 */
async function withAbort<T>(
  signal: AbortSignal | undefined,
  run: () => Promise<T>,
  onAbort: () => Promise<string>,
): Promise<T> {
  if (!signal) {
    return run()
  }

  if (signal.aborted) {
    throw new Error('Aborted')
  }

  return new Promise<T>((resolve, reject) => {
    const onAbortEvent = () => {
      void onAbort().then((outcome) => reject(new Error(outcome)))
    }

    signal.addEventListener('abort', onAbortEvent, { once: true })

    run()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbortEvent))
  })
}

/** Told of a command that a stop could not end. */
type OnLeftRunning = (left: {
  readonly execId: string
  readonly command: string
  readonly reason: string
}) => Promise<void>

/**
 * Runs a command in the sandbox, and stops it there when the turn is stopped. Looms has given up on
 * the tool by then and keeps nothing it says, so `onLeftRunning` is what tells the session.
 */
export async function runUntilAborted(
  onLeftRunning: OnLeftRunning,
  signal: AbortSignal | undefined,
  sandbox: SessionSandboxStub,
  command: string,
  options: Omit<ExecOptions, 'execId'>,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const execId = crypto.randomUUID()

  return withAbort(
    signal,
    () => sandbox.exec(command, { ...options, execId }),
    async () => {
      try {
        const { stopped } = await answeredInTime(sandbox.kill(execId))

        return stopped ? 'Aborted' : 'Aborted. There was no command left to stop.'
      } catch (cause) {
        const reason = reasonOf(cause)

        console.warn(`A command may still be running in the sandbox after a stop: ${reason}`)

        try {
          await onLeftRunning({ execId, command, reason })
        } catch (failed) {
          console.warn(`The session could not be told of it: ${reasonOf(failed)}`)
        }

        return `Aborted, but the command may still be running in the sandbox: ${reason}`
      }
    },
  )
}

export function createSandboxTools(env: EngineEnv, runId: string, storage?: DurableObjectStorage) {
  let bindingPromise: Promise<SandboxBinding> | null = null

  const execUntilAborted = (
    signal: AbortSignal | undefined,
    sandbox: SessionSandboxStub,
    command: string,
    options: Omit<ExecOptions, 'execId'>,
  ) =>
    runUntilAborted(
      async (left) => {
        await loomsStub(env.LOOMS_RUN, runId).signal([reportLeftRunning(left)], {
          wake: 'schedule',
        })
      },
      signal,
      sandbox,
      command,
      options,
    )

  async function resolveBinding(): Promise<SandboxBinding> {
    bindingPromise ??= (async () => {
      const stored = await readSandboxBinding(storage, runId)

      if (stored) {
        return stored
      }

      return { sandboxName: runId, repos: [] }
    })()

    const bound = await bindingPromise

    // Asked each time: the person the session works for, and so its sandbox, can change.
    return {
      ...bound,
      sandboxName: await sandboxNameForSession(env, storage, runId, bound.sandboxName),
    }
  }

  async function prepare(): Promise<{ cwd: string; repos: SandboxBinding['repos'] }> {
    const binding = await resolveBinding()

    // Sets the sandbox up, and first moves the session into it if it was working elsewhere.
    await prepareSessionSandbox(env, storage, runId, binding)

    return {
      cwd: sessionWorkDir(runId, binding.repos),
      repos: binding.repos,
    }
  }

  /** What a tool answers when asked to write somewhere the session's work does not live. */
  const outside = (path: string, cwd: string) =>
    insideSessionWorktree(runId, path, cwd)
      ? null
      : {
          path,
          ok: false,
          error: `${path} is outside this session's worktree. Files written there are not shown, saved or shared. Write inside ${worktreeRoot(runId)} instead; a relative path starts in ${cwd}.`,
        }

  /**
   * What the language server says about a file the agent just changed, so a type error shows up
   * in the same turn that caused it. Never fails the write it follows: a sandbox with no
   * language server, or one that is still starting, simply has nothing to add.
   */
  async function diagnose(
    path: string,
    cwd: string,
    sandboxName: string,
    signal: AbortSignal | undefined,
  ): Promise<ToolDiagnostics> {
    if (!isLspDiagnosablePath(path)) {
      return {}
    }

    const sandbox = sandboxStub(env, sandboxName)
    const file = shellQuote(resolvePath(path, cwd))

    try {
      const result = await execUntilAborted(
        signal,
        sandbox,
        `[ -f ${LSP_CLI_PATH} ] && node ${LSP_CLI_PATH} diagnostics ${file} --wait-ms ${LSP_DEFAULT_WAIT_MS}`,
        { cwd, timeoutMs: DIAGNOSTICS_TIMEOUT_MS },
      )

      return toolDiagnostics(result.stdout)
    } catch (cause) {
      if (signal?.aborted === true) {
        throw cause
      }

      return {}
    }
  }

  const readFile = defineTool({
    name: 'read_file',
    description: 'Read a file from the session sandbox workspace',
    input: z.object({
      path: z.string(),
    }),
    handler: async ({ path }, ctx) => {
      const { cwd } = await prepare()
      const binding = await resolveBinding()

      const result = await untilAborted(ctx.signal, () =>
        sandboxStub(env, binding.sandboxName).readFile(path, cwd),
      )

      return {
        path,
        content: result.missing === true ? null : result.content,
        missing: result.missing === true,
        error: result.missing === true ? result.error : null,
      }
    },
  })

  const writeFile = defineTool({
    name: 'write_file',
    description:
      'Write a file in the worker worktree. The result lists any errors the language server finds in it.',
    input: z.object({
      path: z.string(),
      content: z.string(),
    }),
    handler: async ({ path, content }, ctx) => {
      const { cwd } = await prepare()
      const refused = outside(path, cwd)

      if (refused) {
        return refused
      }

      const binding = await resolveBinding()

      await untilAborted(ctx.signal, () =>
        sandboxStub(env, binding.sandboxName).writeFile(path, content, cwd),
      )

      return { path, ok: true, ...(await diagnose(path, cwd, binding.sandboxName, ctx.signal)) }
    },
  })

  const editFile = defineTool({
    name: 'edit_file',
    description:
      'Replace old_text with new_text in a file (exact match). The result lists any errors the language server finds in the file afterwards.',
    input: z.object({
      path: z.string(),
      old_text: z.string(),
      new_text: z.string(),
    }),
    handler: async ({ path, old_text, new_text }, ctx) => {
      const { cwd } = await prepare()
      const refused = outside(path, cwd)

      if (refused) {
        return refused
      }

      const binding = await resolveBinding()

      const result = await untilAborted(ctx.signal, () =>
        sandboxStub(env, binding.sandboxName).editFile(path, old_text, new_text, cwd),
      )

      const diagnostics =
        result.replacements > 0 ? await diagnose(path, cwd, binding.sandboxName, ctx.signal) : {}

      return { path, replacements: result.replacements, ...diagnostics }
    },
  })

  const grep = defineTool({
    name: 'grep',
    description: 'Search files in the worktree for a regex pattern',
    input: z.object({
      pattern: z.string(),
      path: z.string().optional(),
    }),
    handler: async ({ pattern, path }, ctx) => {
      const { cwd } = await prepare()
      const binding = await resolveBinding()

      const result = await untilAborted(ctx.signal, () =>
        sandboxStub(env, binding.sandboxName).grep(pattern, path, cwd),
      )

      return { matches: result.matches }
    },
  })

  const bash = defineTool({
    name: 'bash',
    description:
      'Run a shell command in the shared session worktree. Never sleep to wait for a helper or a person: end your turn instead, and their message wakes you.',
    input: z.object({
      command: z.string(),
      timeout_seconds: z.number().int().min(1).max(600).optional(),
    }),
    handler: async ({ command, timeout_seconds }, ctx) => {
      const idle = idleWaitRefusal(command)

      if (idle !== null) {
        return { stdout: '', stderr: idle, exitCode: 1 }
      }

      const { cwd } = await prepare()
      const binding = await resolveBinding()
      const sandbox = sandboxStub(env, binding.sandboxName)
      const timeoutMs = (timeout_seconds ?? 120) * 1000

      // The session's environment values, asked of the host now and given to this command only.
      const values = await environmentValues(env.ENVIRONMENT, runId, binding.environment)

      return execUntilAborted(
        ctx.signal,
        sandbox,
        command,
        Object.keys(values).length === 0 ? { cwd, timeoutMs } : { cwd, timeoutMs, env: values },
      )
    },
  })

  const gitDiff = defineTool({
    name: 'git_diff',
    description: 'Show the current git diff in the worker worktree',
    input: z.object({}),
    handler: async (_input, ctx) => {
      const { cwd, repos } = await prepare()
      const binding = await resolveBinding()
      const sandbox = sandboxStub(env, binding.sandboxName)

      // With several repositories the starting directory holds them rather than being one.
      if (repos.length > 1) {
        const all = await execUntilAborted(
          ctx.signal,
          sandbox,
          'for repo in */; do (cd "$repo" && git diff); done',
          { cwd },
        )

        return { diff: all.stdout }
      }

      const result = await untilAborted(ctx.signal, () => sandbox.gitDiff(cwd))

      return { diff: result.diff }
    },
  })

  const shareFile = defineTool({
    name: SHARE_FILE_TOOL,
    description:
      "Show a file from the sandbox to the people in the session: an image, a video, an audio clip, a PDF or any other file up to 50 MB. It appears in the conversation and stays in the session's media. Use it for things worth looking at, such as a screenshot, a chart or a recording, not for source files.",
    input: z.object({
      path: z.string().describe('Path of the file in the sandbox'),
      name: z.string().optional().describe('File name to show, when the name on disk is unhelpful'),
    }),
    handler: async ({ path, name }, ctx) => {
      const { cwd } = await prepare()
      const binding = await resolveBinding()

      const result = await untilAborted(ctx.signal, () =>
        shareSandboxFile({
          bucket: env.ASSETS,
          sandbox: sandboxStub(env, binding.sandboxName),
          runId,
          path,
          cwd,
          name: present(name),
          sharedBy: ctx.threadId,
        }),
      )

      const shared: JsonValue = result.ok
        ? { ok: true, path, asset: { ...result.asset } }
        : { ok: false, path, error: result.error }

      return shared
    },
  })

  const openPreview = defineTool({
    name: OPEN_PREVIEW_TOOL,
    description: OPEN_PREVIEW_DESCRIPTION,
    input: OpenPreviewInput,
    handler: async (input, ctx): Promise<JsonValue> => {
      const refused = previewRefusal(input)

      if (refused !== null) {
        return { ok: false, error: refused }
      }

      const { cwd } = await prepare()
      const binding = await resolveBinding()
      const sandbox = sandboxStub(env, binding.sandboxName)

      const record = async (
        target: { readonly port: number; readonly path?: string } | { readonly file: string },
      ) => {
        const opened = reportPreview({ key: ctx.toolCallId, by: ctx.threadId, target })

        await loomsStub(env.LOOMS_RUN, runId).signal([opened], { wake: 'schedule' })
      }

      if (input.port !== undefined) {
        const { port, path } = input

        const checked = await execUntilAborted(ctx.signal, sandbox, portCheckCommand(port, path), {
          cwd,
          timeoutMs: 15_000,
        })

        if (checked.exitCode !== 0) {
          return {
            ok: false,
            error: `Nothing answers on port ${port} in the sandbox. Start the server (bound to 0.0.0.0 or localhost), wait until it is listening, then call ${OPEN_PREVIEW_TOOL} again.`,
          }
        }

        await record(path === undefined ? { port } : { port, path })

        return { ok: true, opened: path === undefined ? { port } : { port, path } }
      }

      const file = worktreeFilePath(runId, input.file ?? '', cwd)

      if (file === null) {
        return {
          ok: false,
          error: `${input.file ?? ''} is outside this session's worktree. Only a file inside ${worktreeRoot(runId)} can be opened; a relative path starts in ${cwd}.`,
        }
      }

      const found = await execUntilAborted(
        ctx.signal,
        sandbox,
        `test -f ${shellQuote(`${worktreeRoot(runId)}/${file}`)}`,
        { cwd },
      )

      if (found.exitCode !== 0) {
        return { ok: false, error: `There is no file at ${file}. Write it first.` }
      }

      await record({ file })

      return { ok: true, opened: { file } }
    },
  })

  return { readFile, writeFile, editFile, grep, bash, gitDiff, shareFile, openPreview }
}

export function createReadOnlySandboxTools(
  env: EngineEnv,
  runId: string,
  storage?: DurableObjectStorage,
) {
  const all = createSandboxTools(env, runId, storage)
  return {
    readFile: all.readFile,
    grep: all.grep,
    gitDiff: all.gitDiff,
  }
}
