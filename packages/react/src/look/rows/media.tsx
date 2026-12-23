import { MediaStrip, useConversation, type ConversationRowProps } from '../../public'
import { clockTime, cn } from '../../ui'
import { Speaker } from './speaker'

/** Files an agent shared, shown in the conversation under the agent's name. */
export function SharedMedia({ item, first, className }: ConversationRowProps<'media'>) {
  const { runId, open } = useConversation()
  const count = item.assets.length

  return (
    <div className={cn('flex flex-col gap-1.5 pl-10', className)}>
      <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[11.5px]">
        {first ? <Speaker threadId={item.threadId} seq={item.seq} /> : null}
        <span>shared {count === 1 ? 'a file' : `${count} files`}</span>
        <span className="message-time tabular-nums">{clockTime(item.ts)}</span>
        <button
          type="button"
          onClick={() => open('media')}
          className="hover:text-foreground ml-auto shrink-0 hover:underline"
        >
          All media
        </button>
      </div>
      <MediaStrip runId={runId} assets={item.assets} />
    </div>
  )
}
