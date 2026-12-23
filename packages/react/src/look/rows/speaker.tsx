import { useConversation } from '../../public'
import { cn } from '../../ui'

/** The name of the agent whose work follows, in its colour. It shows that work's events. */
export function Speaker({ threadId, seq }: { threadId: string; seq: number }) {
  const { identity, inspect } = useConversation()
  const agent = identity(threadId)

  return (
    <button
      type="button"
      onClick={() => inspect(threadId, seq)}
      className={cn('shrink-0 font-medium whitespace-nowrap hover:underline', agent?.role.tone)}
    >
      {agent?.label ?? 'Agent'}
    </button>
  )
}

/** Between a name and what follows it on the same line. */
export function SpeakerDot() {
  return <span className="text-muted-foreground/40 shrink-0 select-none">·</span>
}
