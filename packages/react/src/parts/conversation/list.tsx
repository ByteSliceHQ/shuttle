import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { FollowList, useFollow } from '../../components/follow-list'
import { mergeProps, useRender, type PartProps } from '../part'
import { ConversationRowsContext, useConversation, useRowList } from './context'
import { rowSpeaker, type ConversationRow, type ConversationRows } from './rows'

type DrawEmpty = (state: { readonly ownTimeline: boolean }) => ReactNode

function isDrawEmpty(empty: ReactNode | DrawEmpty): empty is DrawEmpty {
  return typeof empty === 'function'
}

export interface ConversationRowsProps {
  /** What draws each kind of row. `Shuttle.rows` is a whole one to start from. */
  readonly rows: ConversationRows
  /**
   * Shown while there is nothing to list. As a function it is told whether that is an agent's
   * own timeline, which has nothing in it yet, or the session's, which has not been read.
   */
  readonly empty?: ReactNode | DrawEmpty
  /** For the box that scrolls. */
  readonly className?: string
  /** For the whole width of the list a row lies across, such as the room at its sides. */
  readonly itemClassName?: string
  /** For the row itself, such as how wide it may be. */
  readonly rowClassName?: string
  /** Given to what draws a row that arrives while the reader watches, to bring it in. */
  readonly enteringClassName?: string
  /** Room above the first row and below the last, in pixels. */
  readonly paddingStart?: number
  readonly paddingEnd?: number
  /** How tall a row is taken to be until it is measured, in pixels. */
  readonly estimateSize?: number
  /** Drawn over the list, such as `Conversation.Latest`. */
  readonly children?: ReactNode
}

/**
 * The conversation as a list that follows its newest row until the reader scrolls up, drawing
 * only the rows in view. How the rows look is up to `rows`.
 */
export function Rows({
  rows: given,
  empty,
  className,
  itemClassName,
  rowClassName,
  enteringClassName,
  paddingStart = 0,
  paddingEnd = 0,
  estimateSize = 72,
  children,
}: ConversationRowsProps) {
  const { rows: items, ownLatest } = useRowList()
  const { openThreadId } = useConversation()

  // A host may write `rows` out where it uses it. The same components are the same rows, so
  // none is drawn again for a new object around them.
  const { user, agent, thought, tools, question, report, media, notice, delegation } = given

  const rows = useMemo<ConversationRows>(
    () => ({ user, agent, thought, tools, question, report, media, notice, delegation }),
    [user, agent, thought, tools, question, report, media, notice, delegation],
  )

  // History replayed on load renders still; live arrivals settle in once, even if virtualization remounts them.
  const [mountedAt] = useState(() => Date.now())
  const settled = useRef(new Set<string>())

  const onSettled = useCallback((id: string) => {
    settled.current.add(id)
  }, [])

  const list = (
    <FollowList
      // A different thread is a different timeline: start it at its latest, not mid-scroll.
      key={openThreadId ?? 'session'}
      resumeKey={ownLatest}
      items={items}
      getKey={(row) => row.id}
      estimateSize={estimateSize}
      overscan={6}
      paddingStart={paddingStart}
      paddingEnd={paddingEnd}
      viewportClassName={className}
      itemClassName={itemClassName}
      empty={isDrawEmpty(empty) ? empty({ ownTimeline: openThreadId !== undefined }) : empty}
      overlay={children ?? null}
      renderItem={(row, index) => {
        const speaker = rowSpeaker(row)

        return (
          <div className={rowClassName}>
            <Row
              row={row}
              first={
                speaker === undefined ||
                speaker !== rowSpeaker(index > 0 ? items[index - 1] : undefined)
              }
              rows={rows}
              enters={
                (row.kind === 'writing' || row.ts >= mountedAt) && !settled.current.has(row.id)
              }
              enteringClassName={enteringClassName}
              onSettled={onSettled}
            />
          </div>
        )
      }}
    />
  )

  return <ConversationRowsContext value={rows}>{list}</ConversationRowsContext>
}

/** One row, drawn again only when it, or what every row reads, has changed. */
export const Row = memo(function Row({
  row,
  first,
  rows,
  enters,
  enteringClassName,
  onSettled,
}: {
  row: ConversationRow
  first: boolean
  rows: ConversationRows
  enters: boolean
  enteringClassName: string | undefined
  onSettled: (id: string) => void
}) {
  // Keep the first decision for this mount so a re-render never cuts the entrance short.
  const [entering] = useState(enters)

  useEffect(() => {
    onSettled(row.id)
  }, [onSettled, row.id])

  const props = { first, className: entering ? enteringClassName : undefined }

  switch (row.kind) {
    case 'user':
      return <rows.user item={row} {...props} />
    case 'agent':
    case 'writing':
      return <rows.agent item={row} {...props} />
    case 'thought':
      return <rows.thought item={row} {...props} />
    case 'tools':
      return <rows.tools item={row} {...props} />
    case 'question':
      return <rows.question item={row} {...props} />
    case 'report':
      return <rows.report item={row} {...props} />
    case 'media':
      return <rows.media item={row} {...props} />
    case 'notice':
      return <rows.notice item={row} {...props} />
    case 'delegation':
      return <rows.delegation item={row} {...props} />

    default: {
      const exhaustive: never = row
      return exhaustive
    }
  }
})

/**
 * Goes back to the newest row and follows it again. There only while the reader has gone up from
 * it. `data-arrived` is how many rows have come since. It goes inside `Conversation.Rows`.
 */
export function Latest({ render, ...props }: PartProps<'button', { arrived: number }>) {
  const { away, arrived, resume } = useFollow()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: away,
    state: { arrived },
    props: mergeProps<'button'>(
      { type: 'button', onClick: resume, children: 'Jump to latest' },
      props,
    ),
  })
}
