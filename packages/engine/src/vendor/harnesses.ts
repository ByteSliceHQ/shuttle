import {
  ANTIGRAVITY_COMPANION_FILES,
  ANTIGRAVITY_TOKEN_FILE,
} from '@shuttle/sandbox/bridge/protocol'
import { shellQuote } from '@shuttle/sandbox/exec-argv'

import type { VendorHarnessId } from '../harness'

export interface VendorHarnessInfo {
  readonly label: string
  /**
   * Files in the agent's home directory that hold its sign-in. They are saved after sign-in and
   * placed again before each turn, because the container disk does not survive a restart.
   */
  readonly credentialFiles: readonly string[]
  /**
   * Files the agent writes beside its sign-in and wants back with it. They are saved and placed
   * with the sign-in when they exist, but a sign-in without them still counts.
   */
  readonly companionFiles?: readonly string[]
  /** Whether Shuttle can run this agent yet. */
  readonly supported: boolean
  /**
   * Whether a message sent while the agent works reaches it at its next step (Codex's
   * `turn/steer`, Claude Code's input stream). Otherwise it waits for the agent's next turn.
   */
  readonly midRunSteer: boolean
}

const HARNESSES = new Map<string, VendorHarnessInfo>([
  [
    'codex',
    { label: 'Codex', credentialFiles: ['.codex/auth.json'], supported: true, midRunSteer: true },
  ],
  [
    'claude-code',
    {
      label: 'Claude Code',
      // Only the credentials file. `.claude.json` is mostly cached feature flags (140 KB) and
      // Claude Code runs signed in without it.
      credentialFiles: ['.claude/.credentials.json'],
      supported: true,
      midRunSteer: true,
    },
  ],
  [
    'cursor',
    {
      label: 'Cursor',
      // On Linux the CLI writes the account login here after `agent login` (see Cursor auth docs /
      // Sessionboxer). `cli-config.json` under `.cursor` is settings, not the sign-in.
      credentialFiles: ['.config/cursor/auth.json'],
      supported: true,
      // Cursor's CLI takes one prompt per run.
      midRunSteer: false,
    },
  ],
  [
    'antigravity',
    {
      label: 'Antigravity',
      // With no keyring, as in a container, `agy` keeps its Google sign-in in plain files.
      credentialFiles: [ANTIGRAVITY_TOKEN_FILE],
      companionFiles: ANTIGRAVITY_COMPANION_FILES,
      supported: true,
      // Antigravity's CLI takes one prompt per run.
      midRunSteer: false,
    },
  ],
])

export function vendorHarnessInfo(harness: VendorHarnessId): VendorHarnessInfo {
  return (
    HARNESSES.get(harness) ?? {
      label: harness,
      credentialFiles: [],
      supported: false,
      midRunSteer: false,
    }
  )
}

/**
 * Whether an agent on `harness` takes a message at its next step while it works. Shuttle's own
 * loop always does: Looms puts the message before its next model call.
 */
export function takesMessagesMidRun(harness: string): boolean {
  return harness === 'shuttle' || (HARNESSES.get(harness)?.midRunSteer ?? false)
}

/** The harnesses offered on the Connections page, in display order. */
export const CONNECTABLE_HARNESSES = [
  'codex',
  'claude-code',
  'cursor',
  'antigravity',
] as const satisfies VendorHarnessId[]

type Connectable = (typeof CONNECTABLE_HARNESSES)[number]

/**
 * The agents people sign in to that the host offers (`ShuttleHost.harnesses`), in the order
 * Shuttle lists them. Every one when the host did not say.
 */
export function offeredHarnesses(env: {
  readonly HARNESSES?: readonly string[]
}): readonly Connectable[] {
  const wanted = env.HARNESSES

  return wanted === undefined
    ? CONNECTABLE_HARNESSES
    : CONNECTABLE_HARNESSES.filter((harness) => wanted.includes(harness))
}

/**
 * Whether a session may run on `harness`. An agent people sign in to must be one the host
 * offers; Shuttle's own loop and an agent a host registered itself always may.
 */
export function harnessOffered(env: { readonly HARNESSES?: readonly string[] }, harness: string) {
  const connectable = CONNECTABLE_HARNESSES.some((entry) => entry === harness)

  return !connectable || offeredHarnesses(env).some((entry) => entry === harness)
}

/** Every file Shuttle saves and places for an agent's sign-in, companions included. */
export function storedSignInFiles(info: VendorHarnessInfo): readonly string[] {
  return [...info.credentialFiles, ...(info.companionFiles ?? [])]
}

/** A command that succeeds when every sign-in file exists and is not empty. Reads none of them. */
export function signInFilesPresent(homeRelativePaths: readonly string[]): string {
  return homeRelativePaths.length === 0
    ? 'false'
    : homeRelativePaths.map((path) => `test -s "$HOME"/${shellQuote(path)}`).join(' && ')
}

/** A command that deletes the sign-in files, reading none of them. */
export function removeSignInFiles(homeRelativePaths: readonly string[]): string {
  return homeRelativePaths.length === 0
    ? 'true'
    : `rm -f ${homeRelativePaths.map((path) => `"$HOME"/${shellQuote(path)}`).join(' ')}`
}
