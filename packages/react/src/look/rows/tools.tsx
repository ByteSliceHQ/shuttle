import {
  Check,
  ChevronRight,
  CircleStop,
  FileDiff,
  LoaderCircle,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useState } from 'react'

import {
  agentRole,
  callProgress,
  toolDetail,
  useConversation,
  useToolActivity,
  type ConversationRowProps,
  type RecruitedAgent,
} from '../../public'
import { cn, compactJson, shortDuration, useNow } from '../../ui'
import { ArtifactLink } from './artifact-link'
import { Speaker, SpeakerDot } from './speaker'
import { ThinkingText, ThinkingToggle } from './thinking'

/** How an agent someone recruited is doing, in a word. */
const RECRUITED_STATES = {
  working: 'working',
  finished: 'finished',
  failed: 'failed',
  cancelled: 'stopped',
} satisfies Record<RecruitedAgent['state'], string>

type ToolStatus = ReturnType<typeof callProgress>

function ToolStatusIcon({ status }: { status: ToolStatus }) {
  switch (status) {
    case 'running':
      return <LoaderCircle className="text-status-running size-3 shrink-0 animate-spin" />
    case 'ok':
      return <Check className="text-status-completed size-3 shrink-0" />
    case 'error':
      return <X className="text-status-failed size-3 shrink-0" />
    case 'stopped':
      return <CircleStop className="text-muted-foreground size-3 shrink-0" />

    default: {
      const exhaustive: never = status
      return exhaustive
    }
  }
}

function RunningElapsed({ startedAt }: { startedAt: number }) {
  const now = useNow(1_000)

  return (
    <span className="text-status-running ml-auto shrink-0 tabular-nums">
      {shortDuration(Math.max(0, now - startedAt))}
    </span>
  )
}

/** Tool calls an agent made one after another, as one line until the reader opens it. */
export function Tools({ item, first, className }: ConversationRowProps<'tools'>) {
  const { identity, team, inspect, open } = useConversation()
  const { summary, running, failed, durationMs, changed, thinking } = useToolActivity(item)
  const agent = identity(item.threadId)
  const [shown, setShown] = useState(false)
  const collapsedDetail = !shown && running !== undefined ? toolDetail(running) : ''

  /** Who a call recruited and how it is doing: "Engineer helper · working". */
  const helperLine = (helper: RecruitedAgent) =>
    `${identity(helper.threadId)?.label ?? agentRole(helper.agent, team).label} · ${RECRUITED_STATES[helper.state]}`

  return (
    <div className={cn('pl-10', className)}>
      {thinking !== null ? (
        <div className="mb-1.5 flex min-w-0 items-center gap-1.5 text-[11.5px]">
          {first ? (
            <>
              <Speaker threadId={item.threadId} seq={item.seq} />
              <SpeakerDot />
            </>
          ) : null}
          <ThinkingToggle
            thinking={thinking}
            className="text-muted-foreground/80 hover:text-foreground inline-flex min-w-0 items-center gap-1 text-left transition-colors duration-100"
            lineClassName="text-muted-foreground/60 min-w-0 truncate pl-1"
          />
        </div>
      ) : null}
      {thinking?.open === true ? (
        <div className="thinking-trace-body border-border/80 mb-2 ml-1 max-h-56 space-y-2.5 overflow-y-auto border-l py-0.5 pl-3">
          {item.thoughts.map((thought) => (
            <ThinkingText key={thought.id} text={thought.text} />
          ))}
          {thinking.active ? <ThinkingText text={thinking.text} active /> : null}
        </div>
      ) : null}
      <div className="bg-card/60 rounded-lg border text-xs">
        <button
          type="button"
          aria-expanded={shown}
          onClick={() => setShown(!shown)}
          className={cn(
            'hover:bg-accent/40 flex h-8 w-full min-w-0 items-center gap-2 px-2.5 text-left transition-colors duration-100',
            shown ? 'rounded-t-lg' : 'rounded-lg',
          )}
        >
          <ChevronRight
            className={cn(
              'text-muted-foreground ease-snappy size-3 shrink-0 transition-transform duration-150',
              shown && 'rotate-90',
            )}
          />
          {first && thinking === null ? (
            <span className={cn('shrink-0 font-medium whitespace-nowrap', agent?.role.tone)}>
              {agent?.label ?? 'Agent'}
            </span>
          ) : null}
          <span className="text-muted-foreground min-w-0 truncate">{summary}</span>
          {durationMs !== undefined && durationMs >= 1_000 ? (
            <span className="text-muted-foreground/60 shrink-0 whitespace-nowrap tabular-nums">
              {shortDuration(durationMs)}
            </span>
          ) : null}
          {collapsedDetail !== '' ? (
            <span className="text-muted-foreground/60 min-w-0 truncate font-mono text-[11px]">
              {collapsedDetail}
            </span>
          ) : null}
          {failed > 0 ? (
            <span className="text-status-failed ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
              <TriangleAlert className="size-3 shrink-0" />
              {failed} failed
            </span>
          ) : null}
        </button>
        {shown ? (
          <ul className="border-t px-1 py-1">
            {item.calls.map((call) => (
              <li key={call.toolCallId}>
                <button
                  type="button"
                  onClick={() => inspect(item.threadId, call.seq)}
                  className="hover:bg-accent/50 flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left transition-colors duration-100"
                  title={call.error ?? compactJson(call.args, 400)}
                >
                  <ToolStatusIcon status={callProgress(call)} />
                  <span className="text-foreground shrink-0 font-mono text-[11px] whitespace-nowrap">
                    {call.name}
                  </span>
                  {call.helper !== undefined ? (
                    <span className="text-muted-foreground shrink-0 text-[11px] whitespace-nowrap">
                      {helperLine(call.helper)}
                    </span>
                  ) : null}
                  <span className="text-muted-foreground min-w-0 truncate font-mono text-[11px]">
                    {call.error ?? toolDetail(call)}
                  </span>
                  {callProgress(call) === 'running' && call.startedAt !== undefined ? (
                    <RunningElapsed startedAt={call.startedAt} />
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {changed.length > 0 ? (
        <div className="mt-1.5">
          <ArtifactLink icon={<FileDiff />} onOpen={() => open('files')}>
            {changed.length === 1
              ? `Changed ${changed[0]?.split('/').pop() ?? '1 file'}`
              : `Changed ${changed.length.toLocaleString()} files`}
          </ArtifactLink>
        </div>
      ) : null}
    </div>
  )
}
