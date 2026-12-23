import { ChevronRight } from 'lucide-react'

import type { Thinking } from '../../public'
import { cn, latestLine, Markdown, shortDuration } from '../../ui'

/** The button a thought is folded behind: how long it took, or its latest line while it goes on. */
export function ThinkingToggle({
  thinking,
  className,
  lineClassName,
}: {
  thinking: Thinking
  className: string
  lineClassName?: string
}) {
  const { active, open, setOpen, text, durationMs } = thinking
  const line = active && !open ? latestLine(text) : ''

  return (
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={className}>
      <ChevronRight
        className={cn(
          'ease-snappy size-3 shrink-0 transition-transform duration-150',
          open && 'rotate-90',
        )}
      />
      <span
        className={cn(
          'shrink-0 whitespace-nowrap tabular-nums',
          active && 'text-status-running breathe',
        )}
      >
        {active
          ? 'Thinking…'
          : durationMs === undefined
            ? 'Thought'
            : `Thought for ${shortDuration(durationMs)}`}
      </span>
      {line !== '' ? <span className={lineClassName}>{line}</span> : null}
    </button>
  )
}

/** What was thought, as quiet markdown. */
export function ThinkingText({ text, active = false }: { text: string; active?: boolean }) {
  return (
    <Markdown
      text={text}
      streaming={active}
      className="text-muted-foreground text-[12.5px] leading-relaxed"
    />
  )
}

/** A thought above what came of it: a message, or a question. */
export function ThinkingTrace({ thinking }: { thinking: Thinking }) {
  return (
    <>
      <ThinkingToggle
        thinking={thinking}
        className="text-muted-foreground/80 hover:text-foreground inline-flex max-w-full min-w-0 items-center gap-1 text-left text-[11.5px] transition-colors duration-100"
        lineClassName="text-muted-foreground/65 min-w-0 truncate pl-1"
      />
      {thinking.open ? (
        <div className="thinking-trace-body border-border/80 mt-1.5 mb-1 max-h-52 overflow-y-auto border-l py-0.5 pl-3">
          <ThinkingText text={thinking.text} active={thinking.active} />
        </div>
      ) : null}
    </>
  )
}
