import type { ShuttleHost } from '../../shuttle'

/**
 * The GitHub accounts the organization is connected to, those the viewer could connect, and
 * the viewer's own GitHub account. Everything that manages GitHub access reads this one query.
 */
export function githubAccessQuery(host: ShuttleHost) {
  return host.api.github.access.queryOptions()
}
