import type { ConnectableHarness, HostLlmProvider } from '@shuttle/api'
import type { GitAccess, GithubPeople } from '@shuttle/git/access'
import type { StoreAccess } from '@shuttle/git/store/port'
import type { PreviewBrowserPolicy } from '@shuttle/sandbox/bridge/browser/protocol'
import type { EnvironmentPort } from '@shuttle/sandbox/environment'
import type { SkillsPort } from '@shuttle/sandbox/skills'
import { defaultSnapshotSource, type RepoSnapshotSource } from '@shuttle/sandbox/snapshot-source'
import { storeOf } from '@shuttle/sandbox/stores'
import type { LlmAdapter } from '@swirls/looms/agent'
import type { LoomsIds } from '@swirls/looms/core'
import type { Projector } from '@swirls/looms/projectors'

import type { EngineEnv } from '../env'
import type { ProgressReport } from '../session/progress'
import { offeredTeams } from '../team/offered'
import type { ShuttleTeam } from '../team/team'
import { neverExpire, type ApprovalPolicy } from './approvals'
import { sponsorCredentials, type CredentialPort } from './credentials'
import { noIdentity, type IdentityPort } from './identity'
import { noPeople, type PeoplePort } from './people'
import type { PreviewKeys } from './previews'
import { openSessionStart, type SessionStartPort } from './session-start'

/** Identifies the run and organization when asking the host for its inference provider. */
export interface HostLlmRequest {
  readonly runId: string
  readonly orgId: string | null
}

/**
 * Supplies a custom Looms `LlmAdapter` for Shuttle's own agent loop on a run (for
 * example a host's inference gateway). Returning `null` falls back to Shuttle's
 * default OpenRouter adapter (`credentials.modelKey` / `OPENROUTER_API_KEY`).
 */
export type HostLlmResolver = (
  request: HostLlmRequest,
) => Promise<LlmAdapter | null> | LlmAdapter | null

/**
 * Pluggable inference port for Shuttle's own agent loop: `resolve` executes model turns and
 * optional `describe` advertises the provider's name and models to the Build UI. Returning
 * `null` from either falls back to Shuttle's default OpenRouter adapter and model picker.
 */
export interface HostLlmPort {
  readonly resolve: HostLlmResolver
  readonly describe?: (
    request: HostLlmRequest,
  ) => Promise<HostLlmProvider | null> | HostLlmProvider | null
}

/**
 * Everything a host can supply in place of Shuttle's own behaviour. Each port is optional: what
 * a host leaves out is what a standalone Shuttle does.
 */
export interface HostPorts {
  /** Who a request acts for. Standalone: the signed-in person (supplied by the app). */
  readonly identity: IdentityPort
  /** What may start a session. Standalone: everything. */
  readonly sessionStart: SessionStartPort
  /**
   * Whose credential a vendor agent turn runs on, and the API keys the host holds. Standalone: the
   * person it works for, on their own sign-in.
   */
  readonly credentials: CredentialPort
  /** How long an approval waits, and whether the host decides it. Standalone: a person, forever. */
  readonly approvals: ApprovalPolicy
  /**
   * GitHub access, by repository and access. Standalone: Shuttle's own GitHub App, from `env`,
   * narrowed to the repository.
   */
  readonly git: GitAccess | null
  /**
   * GitHub tokens of the host's own people, so someone who approves a pull request can open it
   * in their own name. Standalone: none, so the App opens every pull request (Shuttle's own app
   * supplies the tokens its sign-in keeps).
   */
  readonly githubPeople?: GithubPeople | null
  /**
   * The git store that keeps a repository's session work and, for one that lives nowhere else, the
   * repository itself: remotes by purpose, reads, and publishes. Any smart-HTTP git remote
   * (`gitRemoteStore`) or Code Storage (`codeStorageStore`). Standalone: Code Storage on
   * `PIERRE_ORG` and `PIERRE_PRIVATE_KEY` when both are set.
   */
  readonly store?: StoreAccess | null
  /**
   * Where a sandbox with no machine reads a repository's files from. Standalone: GitHub through
   * `git`, a store through `store` (`defaultSnapshotSource`).
   */
  readonly snapshots?: RepoSnapshotSource | null
  /**
   * The values of a session's environment variable names (`environment.env` on a headless
   * request), asked for each time a command, a setup or an agent run of the session starts and
   * kept nowhere. Standalone: none, so those names get no values.
   */
  readonly environment?: EnvironmentPort | null
  /**
   * Which skills a session gets: folders of instructions (a `SKILL.md` and the files it points
   * at) copied into the session's sandbox when it is prepared, and named to every agent that
   * works in it. Asked with the session's organization, scope and metadata, so the answer may
   * differ by session. Standalone: none, so sessions have no skills.
   */
  readonly skills?: SkillsPort | null
  /** Who is in an organization, for sharing a session. Standalone: supplied by the app. */
  readonly people: PeoplePort
  /** Where preview keys are kept. Without one, sessions have no previews. */
  readonly previews: PreviewKeys | null
  /**
   * Optional pluggable inference port for Shuttle's own agent loop. Returning `null`
   * falls back to Shuttle's default OpenRouter adapter and model picker.
   */
  readonly llm?: HostLlmPort | null
}

/**
 * What a host gives Shuttle: its resources and settings (`env`) and the ports it replaces. This,
 * and not the Worker's whole environment, is what `shuttleModules` takes.
 */
export interface ShuttleHost {
  readonly env: EngineEnv
  readonly ports?: Partial<HostPorts>
  /**
   * What the host also copies a run's events to, beside what Shuttle projects itself: an event
   * log, a stream, an index of its own. Asked once for each run, when its object is configured,
   * with the run's id. Standalone: nothing more.
   */
  readonly projectors?: (run: { readonly runId: string }) => readonly Projector[]
  /**
   * Where a session's progress goes each time it changes: one typed snapshot of its activity, its
   * open question, its pull requests and changes, the pages its agents opened, its agents and its
   * plan (`SessionProgress`), with the parts that differ from the snapshot before. Asked once for
   * each run, when its object is configured, with the run's id; what it answers is called for
   * sessions only, never twice for the same snapshot, and not at all while nothing in it changes.
   * A call that fails is made again, with the newest snapshot, when the session next records
   * something. Standalone: nothing is told, and `headlessProgress` still reads the snapshot.
   */
  readonly progress?: (run: { readonly runId: string }) => ProgressReport
  /**
   * How a run's ids are written: its threads, events and waits, and the child threads a session
   * names. Looms's interface, given to every run's object and to the routes that reach one, so a
   * host that keeps run data in its own tables gets ids in its own format. Standalone: Looms's
   * TypeIDs. In a browser, pass the same format through `runStore` on the React host.
   */
  readonly ids?: LoomsIds
  /**
   * The vendor agents people may use, such as `['claude-code', 'codex']`. An agent left out
   * cannot be reached by any route: it is not listed or signed in to (`connectionsApi`), not set
   * as a session's or the default harness, not put on a team, not chosen a model for, not asked
   * for by a headless start, and a turn on it is refused. Shuttle's own loop is always offered.
   * Standalone: every agent Shuttle can sign in to.
   */
  readonly harnesses?: readonly ConnectableHarness[]
  /**
   * True when no one may change the harness and team new sessions start with, the workspace's
   * defaults: `connectionsApi`'s `setDefault` answers 403 to everyone, and the connections
   * listing says so (`defaultsLocked`), so Shuttle's React parts do not try. A person can still
   * change the harness or team of a session. Standalone: false, and anyone may change them.
   */
  readonly lockSessionDefaults?: boolean
  /**
   * The teams of agents a session can run on, each declared with `defineTeam`: a lead alone, or a
   * lead and the members it hands work to. Every agent they name is registered for every run. A
   * session that reviews a pull request is on the team named `review`, which is Shuttle's own
   * unless one of these has that name. Standalone: Shuttle's own team (`SHUTTLE_TEAM`), its
   * `engineerAgent` leading the vendor agents with `asideAgent` beside the work.
   */
  readonly teams?: readonly ShuttleTeam[]
  /**
   * The name of the team a session is on when it names none. Standalone: the first of `teams`.
   */
  readonly defaultTeam?: string
  /**
   * Enables Shuttle's unattended headless preview browser (`browse_preview`) for vendor turns and
   * sets the default loopback port policy for `ShuttleToolbox.previewBrowser`. A host can also
   * enable it per agent on `defineShuttleAgent({ previewBrowser })`. Standalone: disabled.
   */
  readonly previewBrowser?: boolean | PreviewBrowserPolicy
}

/** The projectors a run gets: Shuttle's own first, then the host's, in the order it gave them. */
export function projectorsFor(
  host: ShuttleHost,
  runId: string,
  own: readonly Projector[],
): Projector[] {
  return [...own, ...(host.projectors?.({ runId }) ?? [])]
}

export interface ResolvedHost {
  /**
   * `host.env`, with the host's Git access, its people's GitHub tokens, git store, snapshot source,
   * environment and skills in place (`GIT_ACCESS`, `GITHUB_PEOPLE`, `STORE`, `SNAPSHOT_SOURCE`,
   * `ENVIRONMENT`, `SKILLS`) when it supplied them, the agents it offers (`HARNESSES`) when it
   * said, whether people may change the defaults for new sessions (`SESSION_DEFAULTS_LOCKED`), and
   * its credential port, or Shuttle's own (`CREDENTIALS`).
   */
  readonly env: EngineEnv
  readonly ports: HostPorts
  /** The host's id format, when it gave one. */
  readonly ids?: LoomsIds
  /** The teams the host offers, with Shuttle's own filled in where it declared none. */
  readonly teams: readonly ShuttleTeam[]
  /** The name of the team a session is on when it names none. */
  readonly defaultTeam: string
}

/** Fills in Shuttle's own behaviour for every port the host left out. */
export function resolveHost(host: ShuttleHost): ResolvedHost {
  const supplied = host.ports ?? {}
  const git = supplied.git ?? null

  // Only what the host supplied goes into `env`: what it left out, the code that reads `env`
  // fills in with Shuttle's own (`storeOf`, `defaultSnapshotSource`).
  let env: EngineEnv = host.env

  if (git !== null) {
    env = { ...env, GIT_ACCESS: git }
  }

  if (supplied.githubPeople !== undefined && supplied.githubPeople !== null) {
    env = { ...env, GITHUB_PEOPLE: supplied.githubPeople }
  }

  if (supplied.store !== undefined && supplied.store !== null) {
    env = { ...env, STORE: supplied.store }
  }

  if (supplied.snapshots !== undefined && supplied.snapshots !== null) {
    env = { ...env, SNAPSHOT_SOURCE: supplied.snapshots }
  }

  if (supplied.environment !== undefined && supplied.environment !== null) {
    env = { ...env, ENVIRONMENT: supplied.environment }
  }

  if (supplied.skills !== undefined && supplied.skills !== null) {
    env = { ...env, SKILLS: supplied.skills }
  }

  const credentials = supplied.credentials ?? sponsorCredentials

  // Read wherever a session's placement or harness is decided, in a turn or outside one.
  env = { ...env, CREDENTIALS: credentials }

  if (host.harnesses !== undefined) {
    env = { ...env, HARNESSES: host.harnesses }
  }

  if (host.lockSessionDefaults === true) {
    env = { ...env, SESSION_DEFAULTS_LOCKED: true }
  }

  if (host.previewBrowser !== undefined) {
    env = { ...env, PREVIEW_BROWSER: host.previewBrowser }
  }

  const store = supplied.store ?? storeOf(host.env)
  const teams = offeredTeams(host.teams, host.defaultTeam)
  const snapshots = supplied.snapshots ?? defaultSnapshotSource(env)

  return {
    env,
    ports: {
      identity: supplied.identity ?? noIdentity,
      sessionStart: supplied.sessionStart ?? openSessionStart,
      credentials,
      approvals: supplied.approvals ?? neverExpire,
      git,
      githubPeople: supplied.githubPeople ?? null,
      store,
      snapshots,
      environment: supplied.environment ?? null,
      skills: supplied.skills ?? null,
      people: supplied.people ?? noPeople,
      previews: supplied.previews ?? null,
      llm: supplied.llm ?? null,
    },
    ids: host.ids,
    teams: teams.offered,
    defaultTeam: teams.defaultTeam,
  }
}
