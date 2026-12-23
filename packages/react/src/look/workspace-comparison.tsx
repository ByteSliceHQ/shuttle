import {
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleDot,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  TriangleAlert,
  Undo2,
} from 'lucide-react'
import { useState, type ReactElement } from 'react'

import {
  Files,
  useFiles,
  useFilesHistory,
  type FilesComparison,
  type HistoryPull,
  type HistoryStop,
  type Word,
} from '../public'
import { cn, Tooltip, TooltipContent, TooltipTrigger } from '../ui'

/** What pressing a button feels like: it gives a little, at once. */
export const PRESS =
  'transition-[color,background-color,border-color,scale] duration-150 ease-snappy active:scale-[0.97]'

/** What a comparison goes by, on one line: a long branch gives way before the words do. */
export function ComparisonWords({
  words,
  whole = false,
}: {
  words: readonly Word[]
  /** Whether something after them gives way in their place. */
  whole?: boolean
}) {
  return words.map((word) => (
    <span
      key={word.text}
      title={word.title}
      className={cn(
        word.kind === 'ref'
          ? 'min-w-0 truncate font-mono last:not-first:max-w-[60%]'
          : whole || words.length > 1
            ? 'shrink-0'
            : 'truncate',
      )}
    >
      {word.text.trim()}
    </span>
  ))
}

function ComparisonIcon({ comparison }: { comparison: FilesComparison }) {
  const { against, pull, title } = comparison

  if (pull !== undefined) {
    return <GitPullRequest className="text-route-constraint" />
  }

  if (against === 'uncommitted') {
    return <CircleDashed className="text-status-waiting" />
  }

  if (against === 'session') {
    return <CircleDot className="text-ring" />
  }

  return title.startsWith('Since') ? <GitCommitHorizontal /> : <GitBranch />
}

const NOTE = 'flex items-start gap-1.5 rounded-md px-2 py-1.5 text-[11.5px]'

/**
 * Says which changes the tab lists for the active repository and lets that be changed: the
 * picker, how many files, a way back to every change, the sentence that spells it out and the
 * session's history drawn as a line. The details fold away for a narrow tab.
 */
export function Comparison() {
  const { repo, comparison, nameComparison } = useFiles()
  const [folded, setFolded] = useState(false)

  if (repo === undefined || comparison === null) {
    return null
  }

  const { pull, measuring, error } = comparison

  return (
    <div className="@container grid shrink-0 gap-2 border-b px-2.5 pt-2 pb-1.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <Files.Compare
          className={cn(
            'focus-visible:ring-ring/50 bg-accent/40 hover:bg-accent flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium outline-none focus-visible:ring-2 [&_svg]:size-3.5 [&_svg]:shrink-0',
            PRESS,
          )}
        >
          <ComparisonIcon comparison={comparison} />
          <ComparisonWords words={nameComparison(repo)} whole={pull !== undefined} />
          {pull !== undefined ? (
            <span className="text-muted-foreground min-w-0 truncate font-normal">
              {pull.pull.title}
            </span>
          ) : null}
          <ChevronDown className="text-muted-foreground" />
        </Files.Compare>
        <Files.CompareAll
          className={cn(
            'text-muted-foreground hover:text-foreground hover:bg-accent/60 focus-visible:ring-ring/50 flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11.5px] outline-none focus-visible:ring-2',
            PRESS,
          )}
        >
          <Undo2 aria-hidden className="size-3" />
          {/* In a narrow tab the arrow stands for the words, which stay for a screen reader. */}
          <span className="sr-only @min-[400px]:not-sr-only">Back to all changes</span>
        </Files.CompareAll>
        {/* Unfolded, the sentence below gives the count, so it is only said here when it is not there. */}
        {measuring || folded || error !== null ? (
          <Files.Count className="text-muted-foreground px-0.5 text-[11.5px] tabular-nums" />
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <Files.PullLink className="text-route-constraint focus-visible:ring-ring/50 flex items-center gap-1 rounded-sm text-[11.5px] outline-none hover:underline focus-visible:ring-2">
            Open #{pull?.pull.number}
            <ExternalLink aria-hidden className="size-3" />
          </Files.PullLink>
          <button
            type="button"
            onClick={() => setFolded((value) => !value)}
            aria-expanded={!folded}
            aria-label={folded ? 'Show comparison details' : 'Hide comparison details'}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex size-6 items-center justify-center rounded-md outline-none focus-visible:ring-2"
          >
            <ChevronRight
              className={cn(
                'ease-snappy size-3.5 transition-transform duration-150',
                !folded && 'rotate-90',
              )}
            />
          </button>
        </span>
      </div>
      <Files.CompareError className={cn(NOTE, 'bg-destructive/10 text-destructive')}>
        <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
        {error}
      </Files.CompareError>
      {/* With nothing measured, the error says all there is to say. */}
      {folded || error !== null ? null : (
        <>
          <Files.Summary className="text-muted-foreground [&_b]:text-foreground [&_code]:bg-accent/60 [&_code]:text-foreground text-[11.5px] leading-relaxed text-pretty [&_b]:font-medium [&_code]:rounded [&_code]:px-1 [&_code]:py-px [&_code]:font-mono [&_code]:text-[10.5px]" />
          <Files.Unpushed className={cn(NOTE, 'bg-status-waiting/10 text-status-waiting')}>
            <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            Some of this is not on GitHub yet. Reviewers of #{pull?.pull.number} see an older
            version until the session pushes.
          </Files.Unpushed>
          <Rail />
        </>
      )}
    </div>
  )
}

/** How long the pointer rests on the line before it says more. Moving along it after that is instant. */
const RAIL_TIP_MS = 150

/** What a stop or a bracket on the line says when pointed at: what it is, then what pressing it does. */
function RailTip({
  heading,
  facts,
  action,
  side = 'bottom',
  children,
}: {
  heading: string
  facts: string | null
  /** What pressing it does. Null where it cannot be pressed. */
  action: string | null
  /** Which way it opens, so it does not cover the line it is about. */
  side?: 'top' | 'bottom'
  children: ReactElement
}) {
  return (
    <Tooltip delayDuration={RAIL_TIP_MS}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} className="grid max-w-64 gap-0.5 px-2.5 py-1.5">
        <span className="text-[11.5px] font-medium text-pretty">{heading}</span>
        {facts !== null ? (
          <span className="text-muted-foreground tabular-nums">{facts}</span>
        ) : null}
        {action !== null ? <span className="text-muted-foreground/80 pt-0.5">{action}</span> : null}
      </TooltipContent>
    </Tooltip>
  )
}

type Stretch = 'lit' | 'aimed' | 'off'

const stretchClass: Record<Stretch, string> = {
  lit: 'bg-ring',
  aimed: 'bg-ring/40',
  off: 'bg-foreground/12',
}

/** The working tree is where the newest work is, so the line starts scrolled to it. */
function startAtEnd(viewport: HTMLElement | null) {
  if (viewport !== null) {
    viewport.scrollLeft = viewport.scrollWidth
  }
}

/**
 * The session's history as a line: where it started, each commit, and the working tree, with the
 * stretch being compared lit and each pull request bracketed over its commits. Each stop is a
 * button that compares from there. At rest a stop is a dot and a name; pointing at it, or
 * reaching it with the keyboard, says the rest and lights what pressing it would compare.
 */
function Rail() {
  const history = useFilesHistory()

  // The stop pointed at, so the line can show what pressing it would compare.
  const [aimed, setAimed] = useState<number | null>(null)

  if (history === null) {
    return null
  }

  const { stops, pulls } = history
  const columns = stops.length

  /** Whether the stretch up to a stop is in the comparison, or would be if the stop aimed at were pressed. */
  const before = (index: number): Stretch | null =>
    index < 1 || index >= columns
      ? null
      : stops[index]?.standing === 'inside'
        ? 'lit'
        : aimed !== null && aimed < index
          ? 'aimed'
          : 'off'

  return (
    <div ref={startAtEnd} className="-mx-2.5 [scrollbar-width:thin] overflow-x-auto px-2.5 pb-1.5">
      <Files.History
        // Room above the line for the brackets and the whole of their labels.
        className="relative grid pt-[26px]"
        style={{
          gridTemplateColumns: `repeat(${columns}, minmax(72px, 1fr))`,
          minWidth: columns * 72,
        }}
      >
        {(stop, index) => (
          <>
            {index === 0
              ? pulls.map((pull) => (
                  <Bracket key={pull.run.pull.number} pull={pull} columns={columns} />
                ))
              : null}
            <Stop
              stop={stop}
              before={before(index)}
              after={before(index + 1)}
              onAim={(on) =>
                setAimed((current) =>
                  on ? (stop.available ? index : null) : current === index ? null : current,
                )
              }
            />
          </>
        )}
      </Files.History>
    </div>
  )
}

/** A pull request, over the commits it has. */
function Bracket({ pull, columns }: { pull: HistoryPull; columns: number }) {
  const { compare } = useFiles()
  const { run, from, to, shown, available } = pull
  const { number } = run.pull

  return (
    <div
      className={cn(
        'pointer-events-none absolute top-[9px] h-[13px] rounded-t-md border border-b-0',
        shown ? 'border-route-constraint' : 'border-route-constraint/45',
      )}
      style={{
        left: `calc(${((from + 1) / columns) * 100}% + 4px)`,
        width: `calc(${((to - from) / columns) * 100}% - 8px)`,
      }}
    >
      <RailTip
        heading={pull.heading}
        facts={pull.facts}
        action={available ? 'Press to show what it changes.' : null}
        side="top"
      >
        <button
          type="button"
          disabled={!available}
          onClick={() => compare(pull.against)}
          aria-label={`Show what pull request ${number} changes`}
          className={cn(
            'focus-visible:ring-ring/50 pointer-events-auto absolute top-0 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border px-1.5 font-mono text-[10px] leading-[14px] transition-colors outline-none focus-visible:ring-2',
            shown
              ? 'bg-route-constraint border-route-constraint text-background'
              : 'bg-background border-route-constraint/60 text-route-constraint hover:border-route-constraint',
          )}
        >
          #{number}
        </button>
      </RailTip>
    </div>
  )
}

function Stop({
  stop,
  before,
  after,
  onAim,
}: {
  stop: HistoryStop
  /** The line on either side of it. Null where the line ends. */
  before: Stretch | null
  after: Stretch | null
  onAim: (on: boolean) => void
}) {
  const { kind, dirty, standing } = stop
  const inside = standing !== 'outside'
  const aim = () => onAim(true)
  const rest = () => onAim(false)

  return (
    <RailTip heading={stop.heading} facts={stop.facts} action={stop.available ? stop.action : null}>
      <Files.Stop
        stop={stop}
        onPointerEnter={aim}
        onPointerLeave={rest}
        onFocus={aim}
        onBlur={rest}
        className="group focus-visible:ring-ring/50 relative flex min-w-0 flex-col items-center gap-1 rounded-md pb-0.5 outline-none focus-visible:ring-2 disabled:cursor-default"
      >
        <span className="relative h-3 w-full">
          {before !== null ? (
            <span
              aria-hidden
              className={cn(
                'absolute top-[5px] right-1/2 left-0 h-0.5 transition-colors duration-150',
                stretchClass[before],
              )}
            />
          ) : null}
          {after !== null ? (
            <span
              aria-hidden
              className={cn(
                'absolute top-[5px] right-0 left-1/2 h-0.5 transition-colors duration-150',
                stretchClass[after],
              )}
            />
          ) : null}
          <span
            aria-hidden
            className={cn(
              'bg-background group-hover:shadow-ring/20 group-focus-visible:shadow-ring/20 absolute top-0 left-1/2 z-10 size-3 -translate-x-1/2 border-2 transition-shadow duration-150 group-hover:shadow-[0_0_0_3px] group-focus-visible:shadow-[0_0_0_3px]',
              kind === 'base' ? 'rounded-[3px]' : 'rounded-full',
              kind === 'worktree' && 'border-dashed',
              dirty
                ? 'border-status-waiting'
                : inside
                  ? 'border-ring'
                  : 'border-muted-foreground/60',
              standing === 'start' && 'bg-ring',
            )}
          />
        </span>
        <span
          title={stop.title}
          className={cn(
            'group-hover:text-foreground max-w-full truncate px-1 text-[10.5px] leading-tight transition-colors duration-150',
            kind !== 'worktree' && 'font-mono',
            dirty ? 'text-status-waiting' : inside ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          {stop.name}
        </span>
      </Files.Stop>
    </RailTip>
  )
}
