import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown } from 'lucide-react'
import {
  useCallback,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
  type TouchEvent,
  type UIEvent,
  type WheelEvent,
} from 'react'

import { cn } from '../lib/cn'
import { ScrollArea } from './ui/scroll-area'

const FOLLOW_THRESHOLD = 24
const USER_INPUT_WINDOW = 400
const FOLLOW_SETTLE_MS = 50

/** Where the reader of a following list is, for whatever is drawn over it. */
export interface FollowState {
  /** Whether the reader has gone up from the newest item, so the list no longer follows it. */
  readonly away: boolean
  /** How many items have arrived since they did. */
  readonly arrived: number
  /** Goes back to the newest item and follows it again. */
  readonly resume: () => void
}

/** Shuttle's button for going back to the newest item of a list. */
export function JumpToLatest({
  arrived,
  ...props
}: Omit<ComponentProps<'button'>, 'children' | 'className'> & { arrived: number }) {
  return (
    <button
      type="button"
      {...props}
      className="float-in bg-popover/95 text-foreground hover:bg-accent absolute bottom-3 left-1/2 z-20 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 text-[11px] font-medium shadow-lg shadow-black/30 backdrop-blur active:scale-[0.97]"
    >
      <ArrowDown className="size-3" />
      Jump to latest
      {arrived > 0 ? (
        <span className="text-muted-foreground tabular-nums">{arrived} new</span>
      ) : null}
    </button>
  )
}

const FollowContext = createContext<FollowState>({ away: false, arrived: 0, resume: () => {} })

/** Where the reader of the list is, for what is given to it as its `overlay`. */
export function useFollow(): FollowState {
  return useContext(FollowContext)
}

function ShuttleOverlay() {
  const { away, arrived, resume } = useFollow()

  return away ? <JumpToLatest arrived={arrived} onClick={resume} /> : null
}

/**
 * A virtualized list that stays pinned to its newest item while following, stops following
 * when the reader scrolls up, and resumes when they return to the bottom. While it is not
 * following it says how many items have arrived since.
 */
export function FollowList<T>({
  items,
  getKey,
  renderItem,
  estimateSize,
  overscan = 8,
  follow: controlledFollow,
  onFollowChange,
  resumeKey,
  paddingStart = 4,
  paddingEnd = 4,
  className,
  viewportClassName,
  itemClassName,
  empty,
  overlay = <ShuttleOverlay />,
}: {
  items: readonly T[]
  getKey: (item: T, index: number) => string | number
  renderItem: (item: T, index: number) => ReactNode
  estimateSize: number
  overscan?: number
  follow?: boolean
  onFollowChange?: (follow: boolean) => void
  /**
   * Following starts again whenever this changes, wherever the reader has scrolled to. For
   * something the reader did that they will want to see land, such as sending a message.
   */
  resumeKey?: string | number
  paddingStart?: number
  paddingEnd?: number
  className?: string
  viewportClassName?: string
  itemClassName?: string
  empty?: ReactNode
  /**
   * Drawn over the list, with `useFollow` to read. Left out, it is Shuttle's button for going back
   * to the newest item.
   */
  overlay?: ReactNode
}) {
  const [ownFollow, setOwnFollow] = useState(true)
  const follow = controlledFollow ?? ownFollow
  const parentRef = useRef<HTMLDivElement>(null)
  const followLock = useRef(false)
  const lastScrollTop = useRef(0)
  const lastInputAt = useRef(Number.NEGATIVE_INFINITY)
  /** When the reader last asked to go up: a wheel, a key or a finger moving that way. */
  const lastUpAt = useRef(Number.NEGATIVE_INFINITY)
  const lastTouchY = useRef<number | undefined>(undefined)

  const setFollow = useCallback(
    (next: boolean) => {
      setOwnFollow(next)
      onFollowChange?.(next)
    },
    [onFollowChange],
  )

  const resumedFor = useRef(resumeKey)

  useEffect(() => {
    if (resumedFor.current !== resumeKey) {
      resumedFor.current = resumeKey
      setFollow(true)
    }
  }, [resumeKey, setFollow])

  // How many items there were when the reader stopped following, to say how many came since.
  const [left, setLeft] = useState({ follow, count: items.length })

  if (left.follow !== follow) {
    setLeft({ follow, count: items.length })
  }

  const arrived = follow ? 0 : Math.max(0, items.length - left.count)

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => estimateSize,
    overscan,
    paddingStart,
    paddingEnd,
    // A list that follows its end starts there. Without this the first frame shows the top and
    // the next one jumps to the bottom, which reads as a flash on every page that opens on a
    // long list. Row heights are estimates at this point; following settles the exact spot.
    initialOffset: () =>
      follow && items.length > 0 ? paddingStart + items.length * estimateSize + paddingEnd : 0,
    getItemKey: (index) => {
      const item = items[index]
      return item === undefined ? index : getKey(item, index)
    },
    // Avoid flushSync during ref measurement / follow-scroll under high event rates.
    useFlushSync: false,
  })

  const totalSize = virtualizer.getTotalSize()
  const viewportHeight = virtualizer.scrollRect?.height ?? 0

  useEffect(() => {
    const el = parentRef.current

    // Content that shrank to fit (e.g. after filtering) never scrolls, so resume following here.
    if (!follow && el && el.scrollHeight <= el.clientHeight + 1) {
      setFollow(true)
    }

    if (!follow || items.length === 0) {
      return () => undefined
    }

    followLock.current = true
    let releaseTimer: ReturnType<typeof setTimeout> | undefined

    const rafId = requestAnimationFrame(() => {
      virtualizer.scrollToIndex(items.length - 1, { align: 'end' })

      releaseTimer = setTimeout(() => {
        followLock.current = false
      }, FOLLOW_SETTLE_MS)
    })

    return () => {
      cancelAnimationFrame(rafId)
      clearTimeout(releaseTimer)
      followLock.current = false
    }
  }, [follow, items.length, setFollow, totalSize, viewportHeight, virtualizer])

  const noteInput = useCallback((event: SyntheticEvent) => {
    lastInputAt.current = event.timeStamp
  }, [])

  const noteWheel = useCallback((event: WheelEvent) => {
    lastInputAt.current = event.timeStamp

    if (event.deltaY < 0) {
      lastUpAt.current = event.timeStamp
    }
  }, [])

  const noteKey = useCallback((event: KeyboardEvent) => {
    lastInputAt.current = event.timeStamp

    if (event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'Home') {
      lastUpAt.current = event.timeStamp
    }
  }, [])

  const noteTouchStart = useCallback((event: TouchEvent) => {
    lastTouchY.current = event.touches[0]?.clientY
  }, [])

  const noteTouchMove = useCallback((event: TouchEvent) => {
    const y = event.touches[0]?.clientY
    const from = lastTouchY.current

    lastInputAt.current = event.timeStamp
    lastTouchY.current = y

    // A finger moving down the screen pulls the list towards its start.
    if (y !== undefined && from !== undefined && y > from) {
      lastUpAt.current = event.timeStamp
    }
  }, [])

  const onScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      const el = parentRef.current

      if (!el) {
        return
      }

      // Row measurement also moves scrollTop, so only an upward scroll right after reader input unfollows.
      const movedUp = el.scrollTop < lastScrollTop.current - 1
      const fromReader = event.timeStamp - lastInputAt.current < USER_INPUT_WINDOW
      lastScrollTop.current = el.scrollTop

      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD
      const readerWentUp = movedUp && event.timeStamp - lastUpAt.current < USER_INPUT_WINDOW

      // The reader going up always wins, even in the middle of following: while an agent writes,
      // the list is being moved to its end many times a second, and a reader who scrolls up
      // then would otherwise be pulled straight back.
      if (follow && readerWentUp && !atBottom) {
        setFollow(false)

        return
      }

      if (followLock.current) {
        return
      }

      if (follow && !atBottom && movedUp && fromReader) {
        setFollow(false)
      } else if (!follow && atBottom) {
        setFollow(true)
      }
    },
    [follow, setFollow],
  )

  return (
    <div className={cn('relative min-h-0 flex-1', className)}>
      <ScrollArea
        viewportRef={parentRef}
        className={cn('size-full', viewportClassName)}
        onViewportScroll={onScroll}
        onWheel={noteWheel}
        onTouchStart={noteTouchStart}
        onTouchMove={noteTouchMove}
        onPointerDown={noteInput}
        onKeyDown={noteKey}
      >
        {items.length === 0 && empty !== undefined ? (
          empty
        ) : (
          <div className="relative w-full" style={{ height: totalSize }}>
            {virtualizer.getVirtualItems().map((row) => {
              const item = items[row.index]

              if (item === undefined) {
                return null
              }

              return (
                <div
                  key={row.key}
                  data-index={row.index}
                  ref={virtualizer.measureElement}
                  className={cn('absolute top-0 left-0 w-full', itemClassName)}
                  style={{ transform: `translateY(${row.start}px)` }}
                >
                  {renderItem(item, row.index)}
                </div>
              )
            })}
          </div>
        )}
      </ScrollArea>
      <FollowContext
        value={{ away: !follow && items.length > 0, arrived, resume: () => setFollow(true) }}
      >
        {overlay}
      </FollowContext>
    </div>
  )
}
