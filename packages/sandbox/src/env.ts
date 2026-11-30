import type { GitEnv } from '@shuttle/git/env'

import type { EnvironmentPort } from './environment'
import type { RepoSnapshotSource } from './snapshot-source'

/** What the sandbox code reads from a host's configuration. */
export interface SandboxEnv extends GitEnv {
  /**
   * The provider the deployment's own sandboxes run on: `memory` (default), `container`
   * (Cloudflare) or `daytona`. A sandbox on a person's machine is local whatever this says.
   */
  readonly SHUTTLE_WORKSPACE_MODE?: string
  readonly DAYTONA_API_KEY?: string
  readonly DAYTONA_API_URL?: string
  readonly DAYTONA_TARGET?: string
  /** Daytona snapshot built from `packages/sandbox/Dockerfile`: the agent CLIs and the bridge. */
  readonly DAYTONA_SNAPSHOT?: string
  readonly SHUTTLE_PREVIEW_HOST?: string
  /**
   * Where a sandbox with no machine reads a repository's files from. Unset: GitHub through
   * `GIT_ACCESS`, a store through `CODE_STORAGE` (`defaultSnapshotSource`).
   */
  readonly SNAPSHOT_SOURCE?: RepoSnapshotSource
  /**
   * The host's resolver of a session's environment variable names to values. The run asks it each
   * time a command, a setup or an agent run starts and hands the values to that process; the
   * sandbox never stores them. Unset: a session's environment names get no values.
   */
  readonly ENVIRONMENT?: EnvironmentPort
}
