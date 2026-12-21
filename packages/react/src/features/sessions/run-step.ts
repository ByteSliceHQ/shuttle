import { useLiveFold, useProjection, useRunStore } from '@swirls/looms/react'

import {
  sessionFeed,
  vendorLiveFeed,
  withLiveVendorSteps,
  type SessionFeed,
  type ToolCallItem,
} from './session-feed'
import { toolPathOf } from './tool-args'
import { toolKind } from './tool-summary'

/** What a session's agents did last, for a page that says what a session is up to in a line. */
export interface RunStep {
  /** Changes with each step, so a list of them can tell one from the next. */
  readonly id: string
  /** The step in a few words: "Editing index.html", "Running a command", "Thinking". */
  readonly label: string
  readonly status: 'running' | 'done' | 'failed'
}

/** Shuttle's own tools whose names say less than what they do. */
const NAMED = new Map([
  ['update_plan', 'Updating the plan'],
  ['open_preview', 'Opening the page'],
  ['inspect_browser', 'Looking at the page'],
])

function named(verb: string, call: ToolCallItem): string {
  const file = toolPathOf(call.args)?.split('/').pop()

  return file === undefined || file === '' ? `${verb} files` : `${verb} ${file}`
}

function labelOf(call: ToolCallItem): string {
  // A vendor's agent calls Shuttle's tools under its own prefix: `mcp__shuttle__update_plan`.
  const name = call.name.split('__').pop() ?? call.name
  const known = NAMED.get(name)

  if (known !== undefined) {
    return known
  }

  const kind = toolKind(name)

  switch (kind) {
    case 'read':
      return named('Reading', call)
    case 'edit':
      return named('Editing', call)
    case 'run':
      return 'Running a command'
    case 'search':
      return 'Searching the files'
    case 'other':
      return `Using ${name.replaceAll('_', ' ')}`

    default: {
      const exhaustive: never = kind
      return exhaustive
    }
  }
}

function statusOf(call: ToolCallItem): RunStep['status'] {
  switch (call.status) {
    case 'running':
      return 'running'
    case 'ok':
      return 'done'
    case 'error':
    case 'stopped':
      return 'failed'

    default: {
      const exhaustive: never = call.status
      return exhaustive
    }
  }
}

/** The last `limit` steps of a feed, oldest first: its tool calls and thoughts, not its messages. */
export function recentSteps(feed: SessionFeed, limit: number): readonly RunStep[] {
  const steps: RunStep[] = []

  for (let index = feed.items.length - 1; index >= 0 && steps.length < limit; index -= 1) {
    const item = feed.items[index]

    if (item?.kind === 'thought') {
      steps.push({ id: item.id, label: 'Thinking', status: 'done' })
    }

    if (item?.kind === 'tools') {
      for (const call of item.calls.toReversed()) {
        steps.push({ id: call.toolCallId, label: labelOf(call), status: statusOf(call) })
      }
    }
  }

  return steps.slice(0, limit).toReversed()
}

/**
 * What the session `runId` names has been doing, a step at a time, live and oldest first: the
 * files its agents read and changed and the commands they ran, each as a few words. For a page
 * that is not a session view and wants to say what is going on in one. It needs
 * `<Shuttle.Provider>` above it and no `<Shuttle.Session>`.
 */
export function useRunSteps(runId: string, limit = 5): readonly RunStep[] {
  const store = useRunStore(runId)
  const feed = useProjection(store, sessionFeed)
  const live = useLiveFold(store, vendorLiveFeed)

  return recentSteps(withLiveVendorSteps(feed, live), limit)
}
