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

## Where things open

A press in a part often wants something shown: a file named in a message, a page an agent opened,
an agent's steps. In Shuttle's page those are tabs beside the conversation and a drawer under it. A
page with places of its own takes the press instead:

```tsx
<Shuttle.Session
  id={sessionId}
  onOpen={(opening) => {
    switch (opening.kind) {
      case 'artifact':
        // 'browser', 'files', 'file', 'media', or a kind of your own, and what it is to show.
        return show(opening.artifact, opening.target)
      case 'events':
        return showSteps(opening.threadId, opening.seq)
    }
  }}
>
```

- With `onOpen` the session opens none of its own tabs or panes, for a press or by itself. A page
  that follows what agents open reads `useSessionProgress().previews`.
- The agent and step that were pressed are kept all the same: `Shuttle.Events`, wherever it is put,
  shows them.
- A part of your own asks the same way, with `openArtifact` and `inspect` from `useSteadySession()`.
- `Shuttle.Artifact` draws any one artifact, in any place, from its kind and target.

A page that wants Shuttle's tabs and only draws them its own way reads `useArtifactTabs()` (each with
its `label`, `icon`, `active`, `show` and `close`, and the `launchers` that open one) and puts
`<Artifacts.Panel toolbar={…} empty={…} />` where the active one goes.

## Header

```tsx
<Header.Root className="flex items-center gap-3 p-4">
  <Header.Title className="text-xl" />
  <Header.Trail />
  <Header.Status className="text-sm data-[status=needs_input]:text-amber-600" />
  <Header.Pulls />
  <Header.Publish render={<MyButton />} />
  <Header.Menu>
    <Header.CopyId />
  </Header.Menu>
</Header.Root>
```

- **Where you are:** `Folder`, `Title`, and inside an agent's timeline `Trail`, which has `Leave` and a
  `Step` for each level above. Give `Trail` a function to draw the steps yourself:
  `{(steps) => steps.map((step) => step.current ? step.label : <Header.Step step={step} />)}`.
- **How it is going:** `Status` (nothing while idle), `Connection` (nothing while live), `Reviewed`.
- **Whole widgets:** `Pulls`, `Permissions`, `Worktree`, `Publish`, `Place`, `Share` and `Menu`. They
  keep Shuttle's look in what they open. `className` is added to their button, and `render` puts
  yours in its place, with none of Shuttle's classes.
- **In the menu or out of it:** `OpenCommands`, `ToggleEvents` and `CopyId` are menu items inside
  `Header.Menu` and plain buttons anywhere else.

`useSessionPulls()` has the pull request the session reviews and the ones it opened. To change
Shuttle's arrangement and not its header, give `Shuttle.SessionLayout` a `header`.

## Browser

A page of the session's, in parts that stand anywhere inside `Browser.Root`: over the page, beside it,
or in a bar of the host's own. It works inside a session and outside one, with `Shuttle.Provider` above.

```tsx
<Browser.Root id={sessionId} onSend={addToMessage} className="flex h-full flex-col">
  <Browser.Page empty={<p>Your page is on its way.</p>} className="flex-1" />
  <footer>
    <Browser.PageName />
    <Browser.Reload />
    <Browser.Comment render={<MyButton />} />
  </footer>
</Browser.Root>
```

- **What is shown.** Left alone, the page the session's agents opened last. `target` says which, and
  with `onTarget` the host keeps where the person went.
- **Getting about:** `Back`, `Forward`, `Reload`, `Address` (a form, with `AddressInput` in it), `Pages`
  (a choice once agents have opened two), `PageName`, `OpenExternally`.
- **How wide:** `Sizes`, with a `Size` for each width, in CSS pixels.
- **A workspace file:** `Source` (with `onSource`), `Download`, and `Saved` for a copy from a sandbox that
  is not running.
- **Marking it:** `Comment` takes the tools out. `Page` draws them over itself, unless `Tools` is
  somewhere else, which then wants `Review` (what sends the marks) with it. `Note` says why a page can
  only be looked at, and `AgentAccess` and `AgentRead` are about the agents that look at it.
- **The page:** `Page` is whole: the frame, the tools, what was found on it and the review. `Start`,
  given as its `empty`, asks what to open.

`useBrowser()` has all of it for a part of your own. Shuttle's two bars are made of these:
`<Shuttle.BrowserBar />`, with an address to type, and `<Shuttle.PageBar />`, with the page's name.
Either goes in `Browser.Root`, or in the `toolbar` of `Shuttle.Artifact`.
