import type { ProjectionDefinition } from '@swirls/looms/core'

import type { SessionEvent } from '../events/event-catalog'

/** Whether an event is a step that may have changed the session's files: tools are how agents do. */
export function touchesWorktree(event: SessionEvent): boolean {
  return event.type.startsWith('agent.tool') || event.type.includes('tool')
}

/**
 * How many steps so far may have changed the session's files. It goes up with each, so whatever
 * shows the files knows to read them again, and it is kept as the log is read instead of being
 * counted over the whole log each time.
 */
export const worktreeRevision: ProjectionDefinition<number> = {
  name: 'shuttleWorktreeRevision',
  initialState: 0,
  reduce: (count, event): number => (touchesWorktree(event) ? count + 1 : count),
}
