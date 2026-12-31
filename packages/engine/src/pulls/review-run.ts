import { orgOfRun, parseRunId, scopedRunId } from '@shuttle/api'

const AUTOMATIC_REVIEW = /^review-.+-\d+-[0-9a-f]{8}$/

/** The run of the review Shuttle starts itself of a pull request's head, beside its pulls run. */
export function automaticReviewRunId(
  pullsRunId: string,
  pull: { readonly fullName: string; readonly number: number; readonly headSha: string },
): string {
  return scopedRunId(
    orgOfRun(pullsRunId),
    `review-${pull.fullName.replace('/', '-')}-${pull.number}-${pull.headSha.slice(0, 8)}`,
  )
}

/**
 * Whether a run is a review Shuttle started itself. Its id says so: a session a person or a host
 * starts has an id of another form, which no request can choose.
 */
export function isAutomaticReview(runId: string): boolean {
  return AUTOMATIC_REVIEW.test(parseRunId(runId).local)
}
