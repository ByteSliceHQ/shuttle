# Composing Shuttle's parts

Shuttle's React package has three layers. Take the highest one that gives you the page you want.

1. **Shuttle's look** (`Shuttle.Conversation`, `Shuttle.Composer`, `Shuttle.SessionHeader`,
   `Shuttle.SessionLayout`): whole, styled, for a page that should look like Shuttle.
2. **Parts** (`Composer.*`, `Conversation.*`, `Message.*`, `Header.*`, `Browser.*`): what each thing
   does, with no styling at all. Put them in any order, leave them out, and dress them yourself.
3. **Hooks** (`useSessionComposer`, `useConversation`, `useSteadySession`): the state and the actions
   alone, for something the parts do not draw.

Shuttle's look is made from the parts and hooks, and may use nothing a host cannot: lint refuses an
import of the package's insides from `packages/react/src/look`. So whatever Shuttle's own page does, a
page that looks nothing like it can do.

## What every part does

- It draws one element, with that element's props, and carries **no class names or styles**.
- **`render`** draws something else in its place, as in Base UI: `<Composer.Submit render={<MyButton />} />`,
  or a function of the props and the part's state.
- **State is on the element** as `data-` attributes (`data-dropping`, `data-working`), for a stylesheet.
- **Handlers are merged.** Yours runs first; `event.preventBaseUIHandler()` stops the part's own.
- **It draws nothing where it has nothing to do.** A stop button is not there while nothing runs, so a
  host lists the parts it wants and needs no conditions.
- It has a name for assistive technology that suits what it does, which the host may replace.

A part for a whole widget (the model picker, the diff viewer, the terminal, a page in its frame) stays
whole. It takes `className`, and `render` for what opens it.

## Conversation

`Conversation.Root` holds the conversation of the session around it, or of the agent whose own
timeline is open. `Conversation.Rows` lists it: it follows the newest row until the reader scrolls
up, and draws only what is in view. What a row looks like is up to a component for each kind of row,
given the `item`, whether it is the `first` of its speaker's, and a `className` to pass on.

`Shuttle.rows` has Shuttle's own for every kind, so a page replaces the ones it cares about:

```tsx
import { Conversation, Message, Shuttle, type ConversationRowProps } from '@swirls/shuttle/react'

function MyMessage({ item, className }: ConversationRowProps<'user'>) {
  return (
    <Message.Root item={item} className={className}>
      <Message.Author /> <Message.Time />
      <Message.Text className="my-words" />
      <Message.Attachments>
        {({ asset, url }) => <a href={url}>{asset.name}</a>}
      </Message.Attachments>
      <Message.Unread>
        <Message.Edit /> <Message.Withdraw />
      </Message.Unread>
      <Message.Replies />
    </Message.Root>
  )
}

const rows = { ...Shuttle.rows, user: MyMessage }

function MyConversation() {
  return (
    <Conversation.Root>
      <Conversation.Rows rows={rows} className="my-scroller" empty="Nothing yet">
        <Conversation.Latest className="my-button" />
      </Conversation.Rows>
    </Conversation.Root>
  )
}
```

To keep Shuttle's list and change only some rows, `<Shuttle.Conversation rows={{ user: MyMessage }} />`
says the same in one line.

- **One `agent` component draws a message from its first word to its last.** While it is written its
  `item.kind` is `writing`, and `Message.Root` has `data-writing` from its first word.
- **Parts of which there may be several take a function**: `Attachments`, `Links`, `Recipients`. So does
  `Thinking`, which gives the thought, whether it is `open`, and `setOpen`.
- **`Message.Replies` draws answers given beside the work** with the list's own `agent` component, or
  with the `row` it is given.
- **`useMessage()` has the same facts as the parts**, and `useConversation()` what every row may need:
  whose a thread is, what opens a file or an agent's work, and what the reader has folded open.
  Neither changes with the words of another message, so a row reading them is not drawn again for them.
- For the other kinds of row there are `useToolActivity`, `useThought`, `useQuestionAnswer` and
  `usePullReview`, and the whole widgets they are made with: `AskUserForm`, `PullPublishCard`,
  `MediaStrip` and `AgentAvatar`.
