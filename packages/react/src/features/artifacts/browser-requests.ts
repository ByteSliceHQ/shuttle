import type { LiveFoldDefinition } from '@swirls/looms/react'

import { jsonText } from '../../lib/json'
import type { SessionEvent } from '../events/event-catalog'
import { eventFields } from '../sessions/session-feed'

/** A coding agent's question about the page a person has open, waiting for a browser to answer. */
export interface BrowserRequest {
  readonly requestId: string
  /** The agent run the answer goes to. */
  readonly runKey: string
  /** The agent's question as JSON, unchecked. */
  readonly query: string
  /** When the question was asked, in milliseconds since the epoch. */
  readonly at: number
}

/** The agent stops waiting after 20 seconds, so an older question is not worth answering. */
export const browserRequestTtlMs = 20_000

/**
 * The agents' recent questions for the browser. They only ever arrive live, so a browser that
 * opens the session later never answers a question nobody is waiting on.
 */
export const browserRequests: LiveFoldDefinition<readonly BrowserRequest[], SessionEvent> = {
  kind: 'liveFold',
  name: 'shuttleBrowserRequests',
  initialState: [],
  reduce(state, event): readonly BrowserRequest[] {
    if (event.type !== 'shuttle.browser.requested' || event.ephemeral !== true) {
      return state
    }

    const payload = eventFields(event)
    const requestId = jsonText(payload.requestId)
    const runKey = jsonText(payload.runKey)
    const query = jsonText(payload.query)

    if (requestId === undefined || runKey === undefined || query === undefined) {
      return state
    }

    return [
      ...state.filter((request) => event.ts - request.at < browserRequestTtlMs),
      { requestId, runKey, query, at: event.ts },
    ].slice(-20)
  },
}
