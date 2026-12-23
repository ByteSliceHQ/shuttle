import { Fragment, useContext, useState, type ReactNode } from 'react'

import { Prose } from '../../components/markdown'
import { copyMentionedText } from '../../features/sessions/mentions/clipboard'
import { MentionText } from '../../features/sessions/mentions/text'
import { clockTime } from '../../lib/time'
import { mergeProps, useRender, type PartProps } from '../part'
import { ConversationRowsContext, useConversation, useLiveTurns, useRowFacts } from './context'
import { writingMessage, type ConversationRows, type MessageItem } from './rows'
import type { Thinking as ThinkingValue } from './thinking'
import {
  MessageContext,
  useMessage,
  useMessageFacts,
  type MessageAttachment,
  type MessageLink,
  type MessageRecipient,
} from './use-message'

/** A part that draws each of several things its own way: the box, and a function for what is in it. */
type EachProps<Value, State = object> = Omit<PartProps<'div', State>, 'children'> & {
  readonly children: (value: Value) => ReactNode
}

export type MessageState = {
  readonly from: 'person' | 'agent'
  readonly own: boolean
  readonly goal: boolean
  readonly unread: boolean
  readonly writing: boolean
  readonly repeat: boolean
}

/** One message, a person's or an agent's. Its parts go inside, in any order. */
export function Root({
  item,
  render,
  ...props
}: PartProps<'div', MessageState> & { item: MessageItem }) {
  const message = useMessageFacts(item)
  const { from, own, goal, unread, writing, repeat } = message

  const element = useRender({
    defaultTagName: 'div',
    render,
    state: { from, own, goal, unread, writing, repeat },
    props,
  })

  return <MessageContext value={message}>{element}</MessageContext>
}

/** Who said it. An agent's name is a button that shows the events behind the message. */
export function Author({ render, ...props }: PartProps<'span'>) {
  const { item, author } = useMessage()
  const { inspect } = useConversation()

  const own =
    item.kind === 'user'
      ? { children: author }
      : {
          type: 'button',
          children: author,
          onClick: () => inspect(item.threadId, item.kind === 'agent' ? item.seq : undefined),
        }

  return useRender({
    defaultTagName: item.kind === 'user' ? 'span' : 'button',
    render,
    props: mergeProps<'span'>(own, props),
  })
}

/** When it was said. Not there while it is being written. */
export function Time({ render, ...props }: PartProps<'span'>) {
  const { ts } = useMessage()

  return useRender({
    defaultTagName: 'span',
    render,
    enabled: ts !== undefined,
    props: mergeProps<'span'>({ children: ts === undefined ? null : clockTime(ts) }, props),
  })
}

/**
 * Copies the message, keeping what it points at with `@` for pasting back into the message box.
 * `data-copied` is there from when it has been copied until the reader leaves the button.
 */
export function Copy({ render, ...props }: PartProps<'button', { copied: boolean }>) {
  const { item, writing, references } = useMessage()
  const [copied, setCopied] = useState(false)
  const label = copied ? 'Copied' : 'Copy message'

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: item.text.trim() !== '' && !writing,
    state: { copied },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': label,
        title: label,
        children: copied ? 'Copied' : 'Copy',
        onClick: () => {
          // A copy the browser refused leaves the button as it was, so nothing claims it worked.
          copyMentionedText(item.text, references).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        },
        onPointerLeave: () => setCopied(false),
        onBlur: () => setCopied(false),
      },
      props,
    ),
  })
}

/**
 * What it says: a person's words with what they point at as links (`data-mention`), an agent's
 * as markdown (`data-markdown`). Children draw the words another way.
 */
export function Text({ render, ...props }: PartProps<'div'>) {
  const { item, references } = useMessage()
  const { open } = useConversation()

  const words =
    item.kind === 'user' ? (
      <MentionText
        bare
        text={item.text}
        references={references}
        onOpenFile={(path) => open('file', path)}
      />
    ) : (
      <Prose text={item.text} streaming={item.kind === 'writing'} />
    )

  return useRender({
    defaultTagName: 'div',
    render,
    enabled: item.text.trim() !== '',
    props: mergeProps<'div'>({ children: words }, props),
  })
}

/** The files sent with it, each drawn by the function inside. `MediaTile` draws one of any kind. */
export function Attachments({ render, children, ...props }: EachProps<MessageAttachment>) {
  const { attachments } = useMessage()

  return useRender({
    defaultTagName: 'div',
    render,
    enabled: attachments.length > 0,
    props: mergeProps<'div'>(
      {
        children: attachments.map((attachment) => (
          <Fragment key={attachment.asset.id}>{children(attachment)}</Fragment>
        )),
      },
      props,
    ),
  })
}

/** There only while no agent has read the reader's own message, which can still be taken back. */
export function Unread({ render, ...props }: PartProps<'div'>) {
  const { unread } = useMessage()

  return useRender({
    defaultTagName: 'div',
    render,
    enabled: unread,
    props: mergeProps<'div'>({ children: 'Not read yet' }, props),
  })
}

/** Takes an unread message back and puts its text in the message box, to be changed and sent again. */
export function Edit({ render, ...props }: PartProps<'button'>) {
  const { unread, withdraw } = useMessage()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: unread,
    props: mergeProps<'button'>(
      { type: 'button', children: 'Edit', onClick: () => withdraw(true) },
      props,
    ),
  })
}

/** Takes an unread message back. */
export function Withdraw({ render, ...props }: PartProps<'button'>) {
  const { unread, withdraw } = useMessage()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: unread,
    props: mergeProps<'button'>(
      { type: 'button', children: 'Withdraw', onClick: () => withdraw(false) },
      props,
    ),
  })
}

/** Who a person's message is for and how far it has got, each drawn by the function inside. */
export function Recipients({ render, children, ...props }: EachProps<MessageRecipient>) {
  const { recipients } = useMessage()

  return useRender({
    defaultTagName: 'div',
    render,
    enabled: recipients.length > 0,
    props: mergeProps<'div'>(
      {
        children: recipients.map((recipient) => (
          <Fragment key={recipient.threadId ?? recipient.state}>{children(recipient)}</Fragment>
        )),
      },
      props,
    ),
  })
}

/**
 * The answers given to it beside the work, each drawn as an agent's message is in the list around
 * it, or with `row`. One being written shows as it comes.
 */
export function Replies({
  row,
  render,
  ...props
}: Omit<PartProps<'div'>, 'children'> & { row?: ConversationRows['agent'] }) {
  const rows = useContext(ConversationRowsContext)
  const Reply = row ?? rows?.agent
  const { item } = useMessage()
  const { feed, replies } = useRowFacts()
  const { streaming } = useLiveTurns()
  const messageId = item.kind === 'user' ? item.messageId : ''
  const aside = feed.asideFor[messageId]
  const writing = aside === undefined ? undefined : writingMessage(aside, streaming[aside])
  const settled = replies.get(messageId) ?? []
  const shown = writing === undefined ? settled : [...settled, writing]

  return useRender({
    defaultTagName: 'div',
    render,
    enabled: Reply !== undefined && shown.length > 0,
    props: mergeProps<'div'>(
      {
        children: Reply && shown.map((reply) => <Reply key={reply.id} item={reply} first />),
      },
      props,
    ),
  })
}

/** What an agent thought before it, drawn by the function inside, which is also what opens it. */
export function Thinking({
  render,
  children,
  ...props
}: EachProps<ThinkingValue, { active: boolean; open: boolean }>) {
  const { thinking } = useMessage()

  return useRender({
    defaultTagName: 'div',
    render,
    enabled: thinking !== null,
    state: { active: thinking?.active === true, open: thinking?.open === true },
    props: mergeProps<'div'>({ children: thinking === null ? null : children(thinking) }, props),
  })
}

/** The pages an agent's message has to show, each drawn by the function inside. */
export function Links({ render, children, ...props }: EachProps<MessageLink>) {
  const { links } = useMessage()

  return useRender({
    defaultTagName: 'div',
    render,
    enabled: links.length > 0,
    props: mergeProps<'div'>(
      { children: links.map((link) => <Fragment key={link.address}>{children(link)}</Fragment>) },
      props,
    ),
  })
}
