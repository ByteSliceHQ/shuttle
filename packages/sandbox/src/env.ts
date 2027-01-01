import type { GitEnv } from '@shuttle/git/env'

import type { ArchilSandboxPolicy } from './archil'
import type { EnvironmentPort } from './environment'
import type { MicrosandboxPolicy } from './microsandbox'
import type { SkillsPort } from './skills'
import type { RepoSnapshotSource } from './snapshot-source'

/** What the sandbox code reads from a host's configuration. */
export interface SandboxEnv extends GitEnv {
  /**
   * The provider the deployment's own sandboxes run on: `memory` (default), `container`
   * (Cloudflare), `daytona` or `archil`. A sandbox on a person's machine is local whatever this
   * says.
   */
  readonly SHUTTLE_WORKSPACE_MODE?: string
  /**
   * `off` when the deployment keeps no person's own sandbox (Daytona, Archil): every session stays
   * in the sandbox it was bound to, and no sandbox for a person's sign-ins is made. Default on.
   */
  readonly SHUTTLE_PERSONAL_SANDBOXES?: string
  /** The Archil API key. A secret, like `DAYTONA_API_KEY`. */
  readonly ARCHIL_API_KEY?: string
  /** The Archil region sandboxes run in: `aws-us-east-1`, `aws-us-west-2` or `aws-eu-west-1`. */
  readonly ARCHIL_REGION?: string
  /** Archil's control plane, in place of the region's address. For tests and private installs. */
  readonly ARCHIL_API_URL?: string
  /**
   * The image a person's Archil sandbox boots, given by digest: a public reference ending in
   * `@sha256:<digest>`, or the 64-character id of an image built in Archil. Built from
   * `packages/sandbox/Dockerfile` for the agent CLIs and the bridge.
   */
  readonly ARCHIL_IMAGE?: string
  /** vCPUs for a person's Archil sandbox (1 to 32). Default 2. */
  readonly ARCHIL_VCPUS?: string
  /** Memory for a person's Archil sandbox, in MiB (256 to 65536). Default 4096. */
  readonly ARCHIL_MEMORY_MIB?: string
  /**
   * The host's choice of machine for each Archil sandbox that is not a person's own, run on the
   * host's key: image, size, egress, labels and time limits. Unset: such sandboxes are refused.
   */
  readonly ARCHIL_SANDBOXES?: ArchilSandboxPolicy
  readonly DAYTONA_API_KEY?: string
  readonly DAYTONA_API_URL?: string
  readonly DAYTONA_TARGET?: string
  /** Daytona snapshot built from `packages/sandbox/Dockerfile`: the agent CLIs and the bridge. */
  readonly DAYTONA_SNAPSHOT?: string
  /** Local microsandbox daemon URL (`http://127.0.0.1:3047`) when `SHUTTLE_WORKSPACE_MODE=microsandbox`. */
  readonly MICROSANDBOX_URL?: string
  /** Optional bearer token sent to the local microsandbox daemon. */
  readonly MICROSANDBOX_TOKEN?: string
  /**
   * Optional per-sandbox image and resource overrides for local `microsandbox` VMs (for example
   * booting a browser-enabled image only for QA sessions). Unset: the daemon uses its default.
   */
  readonly MICROSANDBOX_SANDBOXES?: MicrosandboxPolicy
  readonly SHUTTLE_PREVIEW_HOST?: string
  /**
   * Where a sandbox with no machine reads a repository's files from. Unset: GitHub through
   * `GIT_ACCESS`, a store through `STORE` (`defaultSnapshotSource`).
   */
  readonly SNAPSHOT_SOURCE?: RepoSnapshotSource
  /**
   * The host's resolver of a session's environment variable names to values. The run asks it each
   * time a command, a setup or an agent run starts and hands the values to that process; the
   * sandbox never stores them. Unset: a session's environment names get no values.
   */
  readonly ENVIRONMENT?: EnvironmentPort
  /**
   * The host's say on which skills a session gets. The run asks it when a session's sandbox is
   * prepared and copies what it answers into the sandbox. Unset: sessions have no skills.
   */
  readonly SKILLS?: SkillsPort
}
