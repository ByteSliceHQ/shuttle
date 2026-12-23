import { ArrowRight, Check, CircleStop, Copy, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import {
  MediaTile,
  MentionText,
  Message,
  useConversation,
  useMessage,
  useMessageWait,
  type ConversationRowProps,
  type MessageRecipient,
} from '../../public'
import { Button, cn, shortDuration } from '../../ui'

/** The brief's place among the folds the conversation remembers. A session has one brief. */
const BRIEF_FOLD = 'brief'

/**
 * What the session was asked to do, as its first two lines. A brief can be a page long, and
 * whoever comes back to a session comes back for what happened since. The rest is one press
 * away, where there is more.
 */
function Brief({ children }: { children: ReactNode }) {
  const { folds } = useConversation()
  const open = folds.isOpen(BRIEF_FOLD)
  const ref = useRef<HTMLDivElement>(null)
  const [cut, setCut] = useState(false)

  // Whether two lines hold all of it depends on how wide the conversation is. Open, there is
  // nothing to measure, and what was last seen stands.
  useEffect(() => {
    const element = ref.current

    if (element === null || open) {
      return
    }

    const observer = new ResizeObserver(() => {
      setCut(element.scrollHeight > element.clientHeight + 1)
    })

    observer.observe(element)

    return () => observer.disconnect()
  }, [open])

  return (
    <>
      <div ref={ref} className={open ? undefined : 'line-clamp-2'}>
        {children}
      </div>
      {cut || open ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => folds.setOpen(BRIEF_FOLD, !open)}
          className="text-muted-foreground hover:text-foreground mt-1 block text-[12px] underline-offset-2 hover:underline"
        >
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </>
  )
}

/** A person's message: on the right, in a bubble, with who it went to under it. */
export function UserMessage({ item, className }: ConversationRowProps<'user'>) {
  const { runId } = useConversation()

  return (
    <Message.Root item={item} className={cn('group/user flex w-full flex-col gap-1.5', className)}>
      <div className="flex flex-col items-end gap-1.5">
        {/* Reversed: the name keeps to the message's edge, and what shows on hover has its room beside it. */}
        <div className="text-muted-foreground flex flex-row-reverse items-center gap-2 pr-1 text-[11px]">
          <Message.Author className="text-foreground/80 font-medium" />
          <Message.Time className="message-time tabular-nums" />
          <Message.Copy
            className="text-muted-foreground hover:text-foreground hover:bg-accent focus-visible:ring-ring/50 inline-flex size-5 items-center justify-center rounded-md opacity-0 transition-[opacity,background-color,color] duration-150 outline-none group-hover/user:opacity-100 focus-visible:opacity-100 focus-visible:ring-[3px] [@media(hover:none)]:opacity-100"
            render={(props, { copied }) => (
              <button {...props}>
                {copied ? (
                  <Check className="text-status-completed size-3" />
                ) : (
                  <Copy className="size-3" />
                )}
              </button>
            )}
          />
        </div>
        <Message.Text className="bg-secondary text-secondary-foreground max-w-[85%] rounded-2xl rounded-tr-md px-3.5 py-2.5 text-[13.5px] leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
          {item.goal ? (
            <Brief>
              <Words />
            </Brief>
          ) : (
            <Words />
          )}
        </Message.Text>
        <Message.Attachments className="flex max-w-[85%] flex-wrap justify-end gap-2">
          {({ asset }) => <MediaTile runId={runId} asset={asset} />}
        </Message.Attachments>
        <Message.Unread className="text-muted-foreground flex items-center gap-1 pr-1 text-[11px]">
          <span title="No agent has read this yet. It is read at the agent's next step.">
            Not read yet
          </span>
          <span aria-hidden>·</span>
          <Message.Edit className="hover:text-foreground underline-offset-2 hover:underline" />
          <span aria-hidden>·</span>
          <Message.Withdraw className="hover:text-foreground underline-offset-2 hover:underline" />
        </Message.Unread>
        <Recipients />
      </div>
      {/* No indent: every agent avatar in the conversation sits on the same left edge. */}
      <Message.Replies className="mt-1 w-full space-y-2" />
    </Message.Root>
  )
}

/** The message's words, with what they point at with `@` marked. */
function Words() {
  const { item, references } = useMessage()
  const { open } = useConversation()

  return (
    <MentionText
      text={item.text}
      references={references}
      onOpenFile={(path) => open('file', path)}
    />
  )
}

/**
 * Who a sent message went to: the lead, the member it addressed, or the aside for one asked
 * beside the work. Until the session takes it, it says the work it is waiting behind.
 */
function Recipients() {
  const { recipients } = useMessage()
  const [first] = recipients

  if (first?.inspect === undefined) {
    return (
      <Message.Recipients className="flex max-w-[85%] flex-col items-end gap-1.5">
        {(recipient) => (
          <>
            <Expected recipient={recipient} />
            {recipient.state === 'sending' ? <Waiting /> : null}
          </>
        )}
      </Message.Recipients>
    )
  }

  return (
    <Message.Recipients className="flex max-w-[85%] flex-wrap items-center justify-end gap-1.5 text-[11px]">
      {(recipient) => <Given recipient={recipient} />}
    </Message.Recipients>
  )
}

/** Who a message is on its way to, before an agent has been given it. */
function Expected({ recipient }: { recipient: MessageRecipient }) {
  const { label, state, beside, summary } = recipient

  return (
    <span
      className={cn(
        'inline-flex h-6 max-w-[85%] items-center gap-1 rounded-full border px-2 text-[11px]',
        beside ? 'text-route-question' : 'text-muted-foreground',
      )}
      title={beside ? 'Answered beside the work, which goes on' : summary}
    >
      {state === 'sending' ? (
        <LoaderCircle className="size-3 animate-spin" />
      ) : (
        <ArrowRight className="size-3" />
      )}
      {label}
      {beside ? <span className="opacity-70">· not interrupting</span> : null}
    </span>
  )
}

/** An agent that has been given a message, and when it reads it. */
function Given({ recipient }: { recipient: MessageRecipient }) {
  const { label, state, inspect } = recipient

  return (
    <button
      type="button"
      onClick={inspect}
      className="text-muted-foreground hover:text-foreground hover:bg-accent inline-flex h-6 items-center gap-1 rounded-full border px-2 transition-colors duration-100"
      title={
        state === 'interrupted'
          ? 'Interrupted the current turn'
          : state === 'waiting'
            ? `${label} reads this when it finishes its current turn`
            : `${label} reads this before its next step`
      }
    >
      <ArrowRight className="size-3" />
      {label}
      {state === 'interrupted' ? (
        <span className="text-route-correction font-medium">interrupt</span>
      ) : state === 'waiting' ? (
        <span className="opacity-70">· after this turn</span>
      ) : null}
    </button>
  )
}

/** The work a message nobody has taken yet is waiting behind. */
function Waiting() {
  const wait = useMessageWait()

  return wait === null ? null : (
    <span className="text-muted-foreground inline-flex max-w-full flex-wrap items-center justify-end gap-2 pr-1 text-[11px]">
      <button type="button" onClick={wait.inspect} className="hover:text-foreground text-left">
        Waiting for {wait.label} to finish{' '}
        <span className="text-foreground/90 font-mono">{wait.toolName}</span>
        <span className="tabular-nums"> · {shortDuration(wait.elapsedMs)}</span>
      </button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={wait.stopping}
        className="h-6 gap-1 px-2 text-[11px]"
        onClick={wait.stop}
      >
        {wait.stopping ? (
          <LoaderCircle className="size-3 animate-spin" />
        ) : (
          <CircleStop className="size-3" />
        )}
        Stop
      </Button>
    </span>
  )
}
