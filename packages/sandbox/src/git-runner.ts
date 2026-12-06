import type { GitRunner } from '@shuttle/git/store/git-runner'

import type { SandboxHost } from './host'

/**
 * A `GitRunner` on a sandbox host: how a store with no read API (`gitRemoteStore`) reads and
 * publishes with plain git on a machine a host keeps for it. Caches go under `root`.
 */
export function sandboxGitRunner(host: SandboxHost, root = '/tmp/shuttle-git'): GitRunner {
  return {
    root,
    async git(args, options) {
      const env = { GIT_TERMINAL_PROMPT: '0', ...options?.env }
      const input = options?.stdin

      const process = await host.exec(
        ['git', ...args],
        input === undefined ? { env } : { env, stdin: new Blob([new Uint8Array(input)]).stream() },
      )

      const output = await process.output()

      return {
        exitCode: output.exitCode,
        stdout: new Uint8Array(output.stdout),
        stderr: new TextDecoder().decode(output.stderr),
      }
    },
  }
}
