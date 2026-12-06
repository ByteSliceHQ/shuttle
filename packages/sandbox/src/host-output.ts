import type { HostExecOptions, HostOutput } from './host'

/**
 * Kept apart from `host.ts`, which loads the Cloudflare container client, so a host that only
 * needs this (Daytona, a person's machine) does not load it too.
 */

/** Hands whole output to `onOutput`, for hosts that cannot stream it. */
export function deliverWhole(output: HostOutput, onOutput: HostExecOptions['onOutput']): void {
  if (onOutput === undefined) {
    return
  }

  if (output.stdout.byteLength > 0) {
    onOutput({ stream: 'stdout', data: new Uint8Array(output.stdout) })
  }

  if (output.stderr.byteLength > 0) {
    onOutput({ stream: 'stderr', data: new Uint8Array(output.stderr) })
  }
}
