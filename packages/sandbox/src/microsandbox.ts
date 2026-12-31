import { nonEmpty } from './text'

/** HTTP headers Shuttle sends to a local microsandbox daemon when a host overrides a sandbox's VM. */
export const MICROSANDBOX_IMAGE_HEADER = 'x-microsandbox-image'
export const MICROSANDBOX_VCPUS_HEADER = 'x-microsandbox-vcpus'
export const MICROSANDBOX_MEMORY_HEADER = 'x-microsandbox-memory-mib'
export const MICROSANDBOX_LABELS_HEADER = 'x-microsandbox-labels'

/** What a host overrides for one local microsandbox VM (such as a browser-enabled QA image). */
export interface MicrosandboxSpec {
  /** OCI image reference or local image tag for this sandbox. */
  readonly image?: string
  /** vCPUs for this sandbox (1 to 32). */
  readonly vcpuCount?: number
  /** Memory limit in MiB (256 to 65536). */
  readonly memoryMib?: number
  /** Optional metadata labels forwarded to the local daemon. */
  readonly labels?: Readonly<Record<string, string>>
}

/**
 * The host's per-sandbox machine choice for local `microsandbox` VMs, mirroring
 * `ArchilSandboxPolicy`. Return `null` or `undefined` to use the daemon's default image and size.
 */
export interface MicrosandboxPolicy {
  sandboxFor(shuttleName: string): MicrosandboxSpec | null | undefined
}

/** Named header map forwarded to the local microsandbox daemon. */
export interface MicrosandboxHeaders {
  [MICROSANDBOX_IMAGE_HEADER]?: string
  [MICROSANDBOX_VCPUS_HEADER]?: string
  [MICROSANDBOX_MEMORY_HEADER]?: string
  [MICROSANDBOX_LABELS_HEADER]?: string
}

/** Encodes a `MicrosandboxSpec` into HTTP headers for the local microsandbox daemon. */
export function microsandboxSpecHeaders(
  spec: MicrosandboxSpec | null | undefined,
): MicrosandboxHeaders {
  if (spec === null || spec === undefined) {
    return {}
  }

  const headers: MicrosandboxHeaders = {}
  const image = nonEmpty(spec.image)

  if (image !== undefined) {
    headers[MICROSANDBOX_IMAGE_HEADER] = image
  }

  if (spec.vcpuCount !== undefined && Number.isInteger(spec.vcpuCount) && spec.vcpuCount >= 1) {
    headers[MICROSANDBOX_VCPUS_HEADER] = String(spec.vcpuCount)
  }

  if (spec.memoryMib !== undefined && Number.isInteger(spec.memoryMib) && spec.memoryMib >= 256) {
    headers[MICROSANDBOX_MEMORY_HEADER] = String(spec.memoryMib)
  }

  if (spec.labels !== undefined && Object.keys(spec.labels).length > 0) {
    headers[MICROSANDBOX_LABELS_HEADER] = JSON.stringify(spec.labels)
  }

  return headers
}
