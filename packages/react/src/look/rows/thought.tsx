import { useThought, type ConversationRowProps } from '../../public'
import { cn } from '../../ui'
import { Speaker, SpeakerDot } from './speaker'
import { ThinkingText, ThinkingToggle } from './thinking'

/** Borderless, for the rare case where a turn settles with only a thought. */
export function Thought({ item, first, className }: ConversationRowProps<'thought'>) {
  const thinking = useThought(item.threadId, item)

  return thinking === null ? null : (
    <div className={cn('pl-10', className)}>
      <div className="flex min-w-0 items-center gap-1.5 py-0.5 text-[11.5px]">
        {first ? (
          <>
            <Speaker threadId={item.threadId} seq={item.seq} />
            <SpeakerDot />
          </>
        ) : null}
        <ThinkingToggle
          thinking={thinking}
          className="text-muted-foreground/80 hover:text-foreground inline-flex min-w-0 items-center gap-1 text-left transition-colors duration-100"
        />
      </div>
      {thinking.open ? (
        <div className="thinking-trace-body border-border/80 mt-1 ml-1 max-h-52 overflow-y-auto border-l py-0.5 pl-3">
          <ThinkingText text={thinking.text} />
        </div>
      ) : null}
    </div>
  )
}
