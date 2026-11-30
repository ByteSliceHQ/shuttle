import { z } from 'zod'

/**
 * What a session gets besides its brief and its repositories: setup commands to run in a
 * repository's worktree, and the names of environment variables whose values a host supplies.
 *
 * Only names and commands travel with a session (in its events, its state and its launch input).
 * Values are asked of the host's `EnvironmentPort` each time a command, a setup or an agent run
 * starts, handed to that process as its environment, and kept nowhere.
 */

/** One repository's setup command. `repo` is the id of one of the session's repositories. */
export interface SessionSetup {
  readonly repo: string
  readonly command: string
}

export interface SessionEnvironment {
  /** Opaque to Shuttle; handed to `EnvironmentPort.values`. */
  readonly scope: string | null
  /**
   * At most one per repository; `repo` is a RepoRef id of the session. Run once in the
   * repository's worktree after the sandbox is prepared.
   */
  readonly setup: readonly SessionSetup[]
  /**
   * Environment variable names whose values the host resolves for every agent run, command and
   * setup of the session. Names only: values are never stored or sent in an event.
   */
  readonly env: readonly string[]
}

/** What values are asked for with. */
export interface EnvironmentRequest {
  readonly runId: string
  readonly scope: string | null
  readonly names: readonly string[]
}

/** The host port that resolves a session's environment variable names to values. */
export interface EnvironmentPort {
  values(request: EnvironmentRequest): Promise<Readonly<Record<string, string>>>
}

/** What an environment variable name may be. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

export const MAX_ENV_NAMES = 50

/** The longest a setup command may be, in characters. */
export const MAX_SETUP_COMMAND = 4000

/** How long a setup command may run. */
export const SETUP_TIMEOUT_MS = 600_000

/** The longest note a setup report carries. */
export const MAX_SETUP_NOTE = 500

/** What happened when a repository's setup was run. */
export interface SetupResult {
  readonly status: 'ok' | 'failed' | 'skipped'
  readonly exitCode: number | null
  /** The command's last output line, or why it was skipped. Never an environment value. */
  readonly note: string | null
}

/** What the sandbox is asked to run for one repository's setup. */
export interface SetupRequest {
  /** The repository's `dir`. */
  readonly dir: string
  readonly command: string
  /** The values for this run, resolved by the caller from the host's port. */
  readonly env: Readonly<Record<string, string>>
}

/**
 * The values `port` gives for `environment`'s names, for one run. Only names the session asked
 * for are kept, and only string values: a name the port does not answer is left unset. Empty when
 * there is no port or no names.
 */
export async function environmentValues(
  port: EnvironmentPort | null | undefined,
  runId: string,
  environment: SessionEnvironment | null | undefined,
): Promise<Record<string, string>> {
  if (port === null || port === undefined || environment === null || environment === undefined) {
    return {}
  }

  const names = environment.env.filter((name) => ENV_NAME.test(name))

  if (names.length === 0) {
    return {}
  }

  const answered = await port.values({ runId, scope: environment.scope, names })
  const values: Record<string, string> = {}

  for (const name of names) {
    const value = answered[name]

    if (value !== undefined) {
      values[name] = value
    }
  }

  return values
}

/**
 * The note a setup report carries: the last non-empty line of `output`, with every environment
 * value in it hidden, cut to {@link MAX_SETUP_NOTE} characters. Null when there is no output.
 */
export function setupNote(output: string, env: Readonly<Record<string, string>>): string | null {
  const line = output
    .split('\n')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .at(-1)

  if (line === undefined) {
    return null
  }

  const hidden = Object.values(env)
    .filter((value) => value !== '')
    .toSorted((a, b) => b.length - a.length)
    .reduce((text, value) => text.replaceAll(value, '***'), line)

  return hidden.slice(0, MAX_SETUP_NOTE)
}

/** Where a sandbox records the setups of one run, outside every worktree. */
export function setupMarkerDir(runId: string): string {
  return `/workspace/.shuttle/setup/${runId}`
}

/** Where a sandbox records that one repository's setup has run for a run. */
export function setupMarkerPath(runId: string, dir: string): string {
  return `${setupMarkerDir(runId)}/${dir}.json`
}

const SetupResultSchema = z.object({
  status: z.enum(['ok', 'failed', 'skipped']),
  exitCode: z.number().nullable(),
  note: z.string().nullable(),
})

/** A setup result read back from its marker file; null for anything else. */
export function readSetupResult(text: string): SetupResult | null {
  try {
    const parsed = SetupResultSchema.safeParse(JSON.parse(text))

    return parsed.success
      ? { ...parsed.data, note: parsed.data.note?.slice(0, MAX_SETUP_NOTE) ?? null }
      : null
  } catch {
    return null
  }
}
