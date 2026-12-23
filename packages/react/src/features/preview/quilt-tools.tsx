import {
  Camera,
  Check,
  MessageSquarePlus,
  MousePointer2,
  Pencil,
  SquareDashedMousePointer,
  Trash2,
  Undo2,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'

import type { Mode } from '@shuttle/quilt'

import { Button } from '../../components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip'

/**
 * Where the tools of a page in a frame stand, and what they do. The page tells whatever shows it
 * each time this changes, so the tools can be on any bar and not only on one over the page.
 */
export interface QuiltControl {
  /** Whether the page is connected. Until it is, it can only be browsed. */
  readonly connected: boolean
  /** What to say of a page that is not connected. Null once it is. */
  readonly note: string | null
  /** Whether a file's frame went somewhere else, where its tools do not follow. */
  readonly strayed: boolean
  /** Whether the person has the marking tools out. */
  readonly marking: boolean
  /** The tool in hand. */
  readonly mode: Mode
  /** Whether something has to be finished first: a comment being written, or a review. */
  readonly busy: boolean
  /** Whether the page has as many marks as it takes. */
  readonly full: boolean
  /** How many marks are on the page. */
  readonly marks: number
  /** Whether what was marked was handed over a moment ago. */
  readonly sent: boolean
  /** Takes the tools out, or puts them away. */
  readonly toggle: () => void
  readonly pick: (mode: Mode) => void
  readonly screenshot: () => void
  readonly undo: () => void
  readonly clear: () => void
  /** Shows what would be sent: the marks, and the page's console, network and clicks. */
  readonly review: () => void
}

const modeTools: [Mode, string, LucideIcon][] = [
  ['browse', 'Browse', MousePointer2],
  ['inspect', 'Inspect element', SquareDashedMousePointer],
  ['comment', 'Comment on element', MessageSquarePlus],
  ['draw', 'Draw on page', Pencil],
]

function QuiltTool({
  label,
  icon: Icon,
  active,
  disabled,
  action,
}: {
  label: string
  icon: LucideIcon
  active?: boolean
  disabled?: boolean
  action: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon-sm"
          variant={active === true ? 'secondary' : 'ghost'}
          className={active === true ? 'text-brand bg-brand/15' : ''}
          disabled={disabled}
          onClick={action}
          aria-label={label}
          aria-pressed={active}
        >
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** The marking tools: what is done to the page, then a screenshot, undo and clear. */
export function MarkingTools({ control }: { control: QuiltControl }) {
  const { mode, busy, full, marks, pick, screenshot, undo, clear } = control

  return (
    <>
      {modeTools.map(([id, label, icon]) => (
        <QuiltTool
          key={id}
          label={label}
          icon={icon}
          active={id === mode}
          disabled={busy || (id !== 'browse' && full)}
          action={() => pick(id === mode ? 'browse' : id)}
        />
      ))}
      <div className="bg-border mx-1 h-4 w-px" />
      <QuiltTool label="Take screenshot" icon={Camera} disabled={busy} action={screenshot} />
      <QuiltTool label="Undo last mark" icon={Undo2} disabled={busy || marks === 0} action={undo} />
      <QuiltTool label="Clear marks and diagnostics" icon={Trash2} disabled={busy} action={clear} />
    </>
  )
}

/** Opens the review of what would be sent. */
export function ReviewButton({ control }: { control: QuiltControl }) {
  return (
    <Button
      variant={control.marks > 0 ? 'brand' : 'secondary'}
      size="sm"
      disabled={control.busy}
      title="Review marks, console, network and clicks"
      onClick={control.review}
    >
      Context{control.marks > 0 ? ' · ' + control.marks : ''}
    </Button>
  )
}

/** A bar over the page that holds its tools. */
export function ToolRow({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b px-2 py-1">
      {children}
    </div>
  )
}

/** A line over the page about a page that is not connected. */
export function PageNote({ children }: { children: ReactNode }) {
  return (
    <div className="text-muted-foreground flex shrink-0 items-center gap-0.5 border-b px-3 py-1.5 text-[11px]">
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </div>
  )
}

/** The whole bar of a page that has it to itself: a Comment button, and the tools it takes out. */
export function QuiltBar({
  control,
  idle,
  done,
}: {
  control: QuiltControl | null
  /** What to say until the page has told where it stands. */
  idle: string
  /** What the Comment button says once the marks were sent. */
  done: string
}) {
  if (control === null || !control.connected) {
    return <PageNote>{control?.note ?? idle}</PageNote>
  }

  return (
    <ToolRow>
      {control.marking ? (
        <MarkingTools control={control} />
      ) : (
        <Button
          variant="ghost"
          size="sm"
          disabled={control.busy}
          aria-pressed={false}
          onClick={control.toggle}
        >
          {control.sent ? (
            <>
              <Check /> {done}
            </>
          ) : (
            <>
              <MessageSquarePlus /> Comment
            </>
          )}
        </Button>
      )}
      <span className="ml-auto" />
      {control.marking ? <ReviewButton control={control} /> : null}
    </ToolRow>
  )
}
