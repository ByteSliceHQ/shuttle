import { useMutation } from '@tanstack/react-query'
import { useCallback, useMemo, useState, type ReactNode } from 'react'

import { servesPreviews } from '../../features/artifacts/artifact-types'
import { useSteadySession, useStreamingTurns } from '../../features/sessions/session'
import { previewsByMessage } from '../../features/sessions/session-progress'
import { repeatedMessages } from '../../features/sessions/timeline'
import { useApi, useTenant } from '../../shuttle'
import {
  ConversationContext,
  LiveTurnsContext,
  RowFactsContext,
  RowListContext,
  type ConversationFolds,
  type ConversationValue,
  type RowFacts,
  type WithdrawMessage,
} from './context'
import { indexThreads, liveTurns, settleTimeline } from './rows'

function useFolds(): ConversationFolds {
  const [open, setOpen] = useState<ReadonlyMap<string, boolean>>(() => new Map())

  return useMemo(
    () => ({
      isOpen: (key) => open.get(key) === true,
      setOpen: (key, next) =>
        setOpen((folds) => (folds.get(key) === next ? folds : new Map(folds).set(key, next))),
    }),
    [open],
  )
}

/** Takes a message back. Edit puts it in the box at once, to be changed while it is taken back. */
function useWithdraw(): WithdrawMessage | undefined {
  const { runId, draftRef, readOnly } = useSteadySession()
  const { mutate } = useMutation(useApi().sessions.withdraw.mutationOptions())

  const withdraw = useCallback<WithdrawMessage>(
    (item, edit) => {
      mutate({ id: runId, messageId: item.messageId })

      if (edit) {
        draftRef?.current?.(item.text)
      }
    },
    [draftRef, runId, mutate],
  )

  return readOnly ? undefined : withdraw
}

/**
 * The conversation of the session around it: its top level, or the open agent's own timeline. It
 * draws nothing itself. `Conversation.Rows` inside it lists what was said and done.
 */
export function Root({ children }: { children: ReactNode }) {
  const session = useSteadySession()
  const streaming = useStreamingTurns()
  const me = useTenant().user.id
  const withdraw = useWithdraw()
  const folds = useFolds()
  const { runId, readOnly, team, identities, identityOf, feed, root, openThreadId } = session
  const { inspect, openThread, openArtifact } = session
  const pages = session.progress.previews
  const previews = servesPreviews(session.artifactTypes, session.previews)
  const { items } = feed
  const threads = useMemo(() => indexThreads(root), [root])

  // The settled part of the timeline is worked out when the session records something, and
  // not again for each word an agent writes after that.
  const timeline = useMemo(
    () => settleTimeline({ items, queued: feed.queued }, threads.parents, openThreadId),
    [items, feed.queued, threads, openThreadId],
  )

  const turns = useMemo(
    () => liveTurns(streaming, feed.asides, timeline, threads.parents, openThreadId),
    [streaming, feed.asides, timeline, threads, openThreadId],
  )

  // The reader's own latest message. Sending one brings the conversation back to its end,
  // however far up they had read: they will want to see it land and what comes of it.
  const ownLatest = useMemo(
    () =>
      items.findLast(
        (item) => item.kind === 'user' && (item.author === undefined || item.author.id === me),
      )?.id,
    [items, me],
  )

  const list = useMemo(
    () => ({
      rows:
        turns.rows.length === 0 && timeline.queued.length === 0
          ? timeline.settled
          : [...timeline.settled, ...turns.rows, ...timeline.queued],
      ownLatest,
    }),
    [timeline, turns.rows, ownLatest],
  )

  const conversation = useMemo<ConversationValue>(
    () => ({
      runId,
      readOnly,
      team,
      openThreadId,
      identity: identityOf,
      withNames: (text) =>
        [...identities.values()].reduce(
          (named, identity) => named.replaceAll(identity.threadId, identity.label),
          text,
        ),
      inspect,
      openThread,
      open: openArtifact,
      previews,
      folds,
    }),
    [
      runId,
      readOnly,
      team,
      openThreadId,
      identities,
      identityOf,
      inspect,
      openThread,
      openArtifact,
      previews,
      folds,
    ],
  )

  // Each of these is the same object until the thing it holds changes, so the rows are told of
  // a new route or a new draft and of nothing else the session records.
  const { routes, deliveries, queued, readMessages, asideFor, messageText, draftReviewComments } =
    feed

  const steady = useMemo<RowFacts['feed']>(
    () => ({
      routes,
      deliveries,
      queued,
      readMessages,
      asideFor,
      messageText,
      draftReviewComments,
    }),
    [routes, deliveries, queued, readMessages, asideFor, messageText, draftReviewComments],
  )

  const opened = useMemo(() => previewsByMessage(items, pages), [items, pages])
  const repeats = useMemo(() => repeatedMessages(items), [items])

  const facts = useMemo<RowFacts>(
    () => ({
      feed: steady,
      opened,
      pages,
      threads: threads.nodes,
      repeats,
      replies: timeline.replies,
      withdraw,
    }),
    [steady, opened, pages, threads, repeats, timeline.replies, withdraw],
  )

  return (
    <ConversationContext value={conversation}>
      <RowFactsContext value={facts}>
        <LiveTurnsContext value={turns.live}>
          <RowListContext value={list}>{children}</RowListContext>
        </LiveTurnsContext>
      </RowFactsContext>
    </ConversationContext>
  )
}
