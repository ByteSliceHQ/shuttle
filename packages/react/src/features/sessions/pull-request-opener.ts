import type { PullRequestOpener, PullRequestOpeners } from '@shuttle/api'

export type { PullRequestOpeners }

/** Who a pull request is opened by: the person approving it, or Shuttle. */
export type OpenAs = PullRequestOpener

/**
 * Who the publish card says opens the pull request. The person approving it, unless they picked
 * Shuttle; Shuttle is not offered as a choice to someone the host cannot act as on GitHub.
 *
 * Null when there is no choice to send: who they can open it as is not known yet, or it can
 * only be Shuttle. The session then settles it the same way.
 */
export function openAsChoice(
  openers: PullRequestOpeners | undefined,
  picked: OpenAs | null,
): OpenAs | null {
  if (openers === undefined || openers.you === null) {
    return null
  }

  return picked ?? 'you'
}
