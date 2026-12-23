import { useMutation } from '@tanstack/react-query'
import { GitPullRequestArrow, LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip'
import { cn } from '../../lib/cn'
import { Trigger, type TriggerProps } from '../../parts/trigger'
import { useApi } from '../../shuttle'
import type { SessionFeed } from './session-feed'

/** How long to wait for the card before saying something went wrong. */
const CARD_TIMEOUT_MS = 30_000

export interface PullRequestState {
  /** A card waiting for someone to publish or discard it. */
  readonly awaiting: string | null
  /** A card that was approved and is being published now. */
  readonly publishing: boolean
}

/** Where the session's pull request stands, from the publish cards in its feed. */
export function pullRequestState(feed: SessionFeed): PullRequestState {
  let awaiting: string | null = null
  let publishing = false

  for (const item of feed.items) {
    if (
      item.kind !== 'question' ||
      !item.approvalId.startsWith('pr_publish_') ||
      item.publish !== undefined
    ) {
      continue
    }

    if (item.decision === undefined) {
      awaiting = item.approvalId
    } else if (item.decision.answer !== null && item.decision.answer !== 'discard') {
      publishing = true
    }
  }

  return { awaiting, publishing }
}

function showCard(approvalId: string) {
  const card = document.querySelector(`[data-approval-id="${CSS.escape(approvalId)}"]`)

  card?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

/**
 * The session's PR button. It works whichever agent runs the session: it opens the publish card
 * at once, titled from the commits, and Shuttle publishes once someone approves it there.
 */
export function OpenPullRequestButton({
  runId,
  feed,
  hasPulls,
  working,
  ...trigger
}: TriggerProps & {
  runId: string
  feed: SessionFeed
  /** The session already opened a pull request, so this one updates it. */
  hasPulls: boolean
  /** The agents are mid-turn: a pull request now could catch half-written work. */
  working: boolean
}) {
  const api = useApi()

  // Asking answers with the id of the publish card, which then arrives on the session's feed.
  const request = useMutation(api.sessions.pullRequest.mutationOptions())
  const [requested, setRequested] = useState<string | null>(null)
  const [timedOut, setTimedOut] = useState(false)
  const { awaiting, publishing } = pullRequestState(feed)

  // The card the button asked for is in the feed, whatever has become of it since.
  const arrived =
    requested !== null &&
    feed.items.some((item) => item.kind === 'question' && item.approvalId === requested)

  // The card the button asked for has arrived: take the person to it.
  useEffect(() => {
    if (arrived) {
      requestAnimationFrame(() => showCard(requested))
    }
  }, [arrived, requested])

  useEffect(() => {
    if (requested === null || arrived) {
      return
    }

    const timer = setTimeout(() => {
      setRequested(null)
      setTimedOut(true)
    }, CARD_TIMEOUT_MS)

    return () => clearTimeout(timer)
  }, [requested, arrived])

  const opening = request.isPending || (requested !== null && !arrived)

  const error = timedOut
    ? 'The pull request card did not appear. Try again in a moment.'
    : (request.error?.message ?? null)

  const label = hasPulls ? 'Update PR' : 'Open PR'

  const disabledReason = publishing
    ? 'Publishing the pull request…'
    : working && awaiting === null
      ? 'Available when the agents finish their turn'
      : null

  const tip =
    error ??
    disabledReason ??
    (awaiting !== null
      ? 'A pull request is waiting for your approval. Show it.'
      : hasPulls
        ? 'Push the latest work to this session’s pull request. You review it before anything is published.'
        : 'Open a pull request of this session’s work. You review the title and description before anything is published.')

  function onClick() {
    setTimedOut(false)
    request.reset()

    if (awaiting !== null) {
      showCard(awaiting)
      return
    }

    request.mutate({ id: runId }, { onSuccess: ({ approvalId }) => setRequested(approvalId) })
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Trigger
          {...trigger}
          own={
            <button
              type="button"
              className={cn(
                'focus-visible:ring-ring/50 inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11px] transition-colors duration-100 outline-none focus-visible:ring-2 disabled:opacity-50',
                awaiting !== null
                  ? 'border-brand/50 text-brand hover:bg-brand/10'
                  : error !== null
                    ? 'border-status-failed/50 text-status-failed'
                    : 'text-muted-foreground hover:text-foreground',
                trigger.className,
              )}
            />
          }
          onClick={onClick}
          disabled={opening || disabledReason !== null}
          aria-label={awaiting !== null ? 'Show the pull request waiting for approval' : label}
        >
          {opening || publishing ? (
            <LoaderCircle className="size-3 animate-spin" />
          ) : (
            <GitPullRequestArrow className="size-3" />
          )}
          <span className="hidden @lg:inline">
            {opening
              ? 'Opening…'
              : publishing
                ? 'Publishing…'
                : awaiting !== null
                  ? 'Review PR'
                  : label}
          </span>
        </Trigger>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" className="max-w-64">
        {tip}
      </TooltipContent>
    </Tooltip>
  )
}
