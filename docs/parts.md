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

## The message box

`Composer` is a message box and nothing more: what is written, the files with it, sending, and stopping. It knows nothing of sessions, so any page can have one, and it has an entry point of its own (`@swirls/shuttle/react/composer`) so that such a page does not load the rest.

```tsx
import { Composer, useComposer } from '@swirls/shuttle/react/composer'

function Reply({ send }: { send: (text: string) => Promise<void> }) {
  const composer = useComposer({ onSend: ({ text }) => send(text) })

  return (
    <Composer.Root composer={composer}>
      <Composer.Form className="reply data-[dropping]:reply-target">
        <Composer.Input placeholder="Reply…" />
        <Composer.Submit render={<MyButton />}>Send</Composer.Submit>
      </Composer.Form>
      <Composer.Error />
    </Composer.Root>
  )
}
```

The box is emptied as a message goes. If `onSend` answers with a promise that fails, what was written comes back with the reason, unless something new was written since. Given `text` and `onTextChange`, the host keeps the text. Given `files`, the box takes files dropped, pasted or chosen, and the host uploads them.

A key handler on `Composer.Input` has the key first. One that uses it calls `event.preventDefault()`, and the box leaves it alone: that is how a menu of commands takes Enter while it is open.

`SessionComposer` is what a session adds, for use with the same parts. `SessionComposer.Root` takes the place of `Composer.Root`: it keeps the draft, uploads to the session, and sends.

```tsx
<SessionComposer.Root>
  <Composer.Form>
    <SessionComposer.SignIn />
    <Composer.Files>
      {(file, remove) => <MyFile key={file.key} file={file} onRemove={remove} />}
    </Composer.Files>
    <Composer.Input />
    <SessionComposer.ModelPicker />
    <Composer.Stop>Stop</Composer.Stop>
    <Composer.Submit>Send</Composer.Submit>
  </Composer.Form>
</SessionComposer.Root>
```

`useSessionComposerState()` has the rest for a part of the host's own: who the message is for (`recipient`), asking beside the work (`aside`), what was taken from a page (`capture`), what `@` offers (`mentions`), and what the session runs on (`agentChoice`, `modelChoice`).
