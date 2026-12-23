import { useMemo } from 'react'

import { changedPaths } from '../../features/artifacts/artifact-links'
import { useSteadySession } from '../../features/sessions/session'
import {
  resolveThreadActivityTone,
  type ThreadActivityTone,
} from '../../features/sessions/session-activity'
import {
  callProgress,
  type ThoughtInfo,
  type ToolCallItem,
} from '../../features/sessions/session-feed'
import { shownToolArgs } from '../../features/sessions/tool-args'
import { runningSummary, toolSummary, toolsDuration } from '../../features/sessions/tool-summary'
import { compactJson } from '../../lib/cn'
import { useConversation, useLiveTurns, useRowFacts } from './context'
import type { ConversationItems } from './rows'
import type { Thinking } from './thinking'

/** What a tool call works on, in a line: its file, its command, or its arguments as they are. */
export function toolDetail(call: ToolCallItem): string {
  const shown = shownToolArgs(call.args)

  return (
    shown.path ??
    shown.command ??
    shown.pattern ??
    shown.text ??
    shown.goal ??
    shown.task ??
    compactJson(call.args, 80)
  )
}

function sumDurations(thoughts: readonly ThoughtInfo[]): number | undefined {
  const known = thoughts.flatMap(({ durationMs }) => (durationMs === undefined ? [] : [durationMs]))

  return known.length === 0 ? undefined : known.reduce((total, each) => total + each, 0)
}

/** What a row of tool calls comes to. */
export interface ToolActivity {
  /** What was done, or is being done now: "read 3 files, ran 1 command", "editing…". */
  readonly summary: string
  /** The latest call still under way. */
  readonly running: ToolCallItem | undefined
  readonly failed: number
  /** How long it all took. Undefined while any of it is under way. */
  readonly durationMs: number | undefined
  /** The files it changed, by their paths. */
  readonly changed: readonly string[]
  /**
   * What the agent thought between the calls. `text` is only what it is thinking now; what it has
   * thought is in the item's `thoughts`. Null when it has thought nothing.
   */
  readonly thinking: Thinking | null
}

/** What a row of tool calls comes to, with the agent's thinking since the last of them. */
export function useToolActivity(item: ConversationItems['tools']): ToolActivity {
  const { folds } = useConversation()
  const live = useLiveTurns().byTools.get(item.id)?.thinking.trim() ?? ''
  const { id, calls, thoughts } = item

  // Worked out when a call changes, and not again for each word of thinking shown with it.
  const done = useMemo(() => {
    const running = calls.findLast((call) => call.status === 'running')

    return {
      running,
      summary: running === undefined ? toolSummary(calls) : runningSummary(running),
      durationMs: running === undefined ? toolsDuration(calls) : undefined,
      // A call that recruits has failed when the agent it started did.
      failed: calls.filter((call) => callProgress(call) === 'error').length,
      changed: changedPaths(calls),
    }
  }, [calls])

  const key = `tools_thought:${id}`

  const thinking =
    thoughts.length === 0 && live === ''
      ? null
      : {
          text: live,
          durationMs: live === '' ? sumDurations(thoughts) : undefined,
          active: live !== '',
          open: folds.isOpen(key),
          setOpen: (open: boolean) => folds.setOpen(key, open),
        }

  return { ...done, thinking }
}

/** What an agent is doing now, for a row that stands for its work. */
export function useThreadActivity(threadId: string | null): ThreadActivityTone {
  const { activity } = useSteadySession()
  const { threads } = useRowFacts()
  const node = threadId === null ? undefined : threads.get(threadId)

  return node === undefined ? 'idle' : resolveThreadActivityTone(activity, node)
}
