import { ChevronRight, CornerDownRight, FileCode2, Globe } from 'lucide-react'
import { useState } from 'react'

import { AgentAvatar, Message, useMessage, type ConversationRowProps } from '../../public'
import { cn, Markdown } from '../../ui'
import { ArtifactLink } from './artifact-link'
import { ThinkingTrace } from './thinking'

/** An agent's message: its icon, its name and its words, with what it thought before them. */
export function AgentMessage({ item, className }: ConversationRowProps<'agent'>) {
  return (
    <Message.Root item={item} className={cn('flex gap-3', className)}>
      <Avatar threadId={item.threadId} />
      <div className="min-w-0 flex-1">
        <div className="text-muted-foreground flex items-center gap-2 text-[11px]">
          <Message.Author className="text-foreground/90 hover:text-foreground shrink-0 font-medium whitespace-nowrap hover:underline" />
          <Message.Time className="message-time shrink-0 whitespace-nowrap tabular-nums" />
          <Typing />
        </div>
        <Body />
      </div>
    </Message.Root>
  )
}

function Avatar({ threadId }: { threadId: string }) {
  return <AgentAvatar identity={useMessage().identity} threadId={threadId} />
}

function Typing() {
  return useMessage().writing ? (
    <span className="text-status-running shrink-0 whitespace-nowrap">typing</span>
  ) : null
}

/** What it says. A message that repeats an earlier one starts folded to a line. */
function Body() {
  const { item, repeat, answers } = useMessage()
  const [shown, setShown] = useState(false)

  if (repeat && !shown) {
    return (
      <button
        type="button"
        onClick={() => setShown(true)}
        aria-expanded={false}
        className="text-muted-foreground/80 hover:text-foreground mt-1 inline-flex max-w-full items-center gap-1 text-left text-[12.5px] transition-colors duration-100"
      >
        <ChevronRight className="size-3 shrink-0" />
        <span className="truncate">Same reply as before</span>
      </button>
    )
  }

  return (
    <>
      {answers !== undefined ? (
        <p className="text-muted-foreground mt-1 flex items-center gap-1 truncate text-[11px]">
          <CornerDownRight className="size-3 shrink-0" />
          <span className="truncate italic">{answers}</span>
        </p>
      ) : null}
      <Message.Thinking className="mt-1 min-w-0">
        {(thinking) => <ThinkingTrace thinking={thinking} />}
      </Message.Thinking>
      <Message.Text
        render={
          <Markdown
            text={item.text}
            streaming={item.kind === 'writing'}
            className="text-foreground/95 mt-1 text-[13.5px] leading-relaxed"
          />
        }
      />
      <Message.Links className="mt-2 flex flex-wrap gap-1.5">
        {({ target, open }) => (
          <ArtifactLink icon={'port' in target ? <Globe /> : <FileCode2 />} onOpen={open}>
            {'port' in target ? (
              <>
                Open preview on port <span className="tabular-nums">{target.port}</span>
                {target.path ?? ''}
              </>
            ) : (
              <>Open {target.file}</>
            )}
          </ArtifactLink>
        )}
      </Message.Links>
    </>
  )
}
