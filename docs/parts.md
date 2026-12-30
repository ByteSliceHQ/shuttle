# Composing Shuttle's parts

Shuttle's React package has three layers. Take the highest one that gives you the page you want.

1. **Shuttle's look** (`Shuttle.Conversation`, `Shuttle.Composer`, `Shuttle.SessionHeader`,
   `Shuttle.SessionLayout`): whole, styled, for a page that should look like Shuttle.
2. **Parts** (`Composer.*`, `Conversation.*`, `Message.*`, `Ask.*`, `Header.*`, `Browser.*`, `Files.*`,
   `Agents.*`, `Events.*`, `Machine.*` and others): what each thing does, with no styling at all. Put them in any
   order, leave them out, and dress them yourself.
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
- **`working` on `Conversation.Rows` fills a silence.** It is drawn under the last row while the agent
  works and no row says so, as when it has a message and has not begun to answer.
- **`Message.Replies` draws answers given beside the work** with the list's own `agent` component, or
  with the `row` it is given.
- **`useMessage()` has the same facts as the parts**, and `useConversation()` what every row may need:
  whose a thread is, what opens a file or an agent's work, and what the reader has folded open.
  Neither changes with the words of another message, so a row reading them is not drawn again for them.
- For the other kinds of row there are `useToolActivity` and `useThought`, and what an agent asks has
  parts of its own (see [Questions](#questions)). The whole widgets are `MediaStrip` and
  `AgentAvatar`.

## Questions

A `question` row is one of three things, and `questionKind(item)` says which: something to answer
(`ask`), changes to publish (`publish`), or a review to submit (`review`). `Shuttle.QuestionCard` is
all three as Shuttle draws them. For your own there is a set of parts for each, inside
`Conversation.Root`. They stay in place once it is decided: the parts for deciding it go, and the
ones that say what came of it are there.

```tsx
import {
  Ask,
  Publish,
  PullReview,
  questionKind,
  type ConversationRowProps,
} from '@swirls/shuttle/react'

function MyQuestion({ item, className }: ConversationRowProps<'question'>) {
  switch (questionKind(item)) {
    case 'ask':
      return (
        <Ask.Root item={item} className={className}>
          <Ask.Text />
          <Ask.Form>
            <Ask.Questions>
              {(question) => (
                <Ask.Question>
                  <legend>{question.header}</legend>
                  <Ask.Options className="my-options" />
                  <Ask.Other />
                </Ask.Question>
              )}
            </Ask.Questions>
            <Ask.Error />
            <Ask.Defer />
            <Ask.Submit render={<MyButton />} />
          </Ask.Form>
          <Ask.Answered />
        </Ask.Root>
      )
    case 'publish':
      return (
        <Publish.Root item={item} fallbackTitle="Changes from Larkspur" className={className}>
          <Publish.Heading />
          <Publish.Updates /> <Publish.StacksOn /> <Publish.ForceUpdates />
          <Publish.Title /> <Publish.Body />
          <Publish.OpenAs /> <Publish.ConnectGithub />
          <Publish.Discard /> <Publish.Draft /> <Publish.Publish /> <Publish.Update />
          <Publish.Pending />
          <Publish.Results />
          <Publish.Error />
          <Publish.TryAgain /> <Publish.TryAgainError />
        </Publish.Root>
      )
    case 'review':
      return (
        <PullReview.Root item={item} className={className}>
          <PullReview.Summary />
          <PullReview.Comments>
            {(comment) => (
              <li>
                <PullReview.Keep comment={comment} /> {comment.path}: {comment.body}
              </li>
            )}
          </PullReview.Comments>
          <PullReview.Verdicts />
          <PullReview.Error />
          <PullReview.Discard /> <PullReview.Submit />
          <PullReview.Outcome />
        </PullReview.Root>
      )
  }
}
```

- **Something to answer.** An agent asks one thing or several together, and `Submit` is off until each
  has an answer. `Questions` draws each with the function inside. `Options` is one tab stop with the
  arrow keys inside, and holds an `Option` for each choice, with `data-picked` on the chosen ones; give
  it a function to draw them yourself. A question in plain words has no options, only `Other`:
  `<Ask.Other render={<textarea />} />` for one with lines. Outside `Questions`, `Ask.Text` is what is
  asked when that is one thing.
- **Changes to publish.** Each part is there only where it applies, so the list above does for a new
  pull request, an update of one, a branch, and every end of each. `data-status` on the root says where
  it stands: `proposed`, `publishing`, `unreported` (approved long ago, and nothing came of it),
  `published`, `failed` or `discarded`. Keep `ForceUpdates` wherever you put the buttons: it says whose
  branches are pushed over.
- **A title left empty** is the `fallbackTitle` you give, else the one that was proposed, else the
  session's own.
- **What was published** is a list of links. Give `Results` a function for your own: it has each
  pull request (`kind: 'pull'`) and each branch (`kind: 'branch'`), whichever repository it is in.
- **A review to submit.** Every comment goes with it until `Keep` is unticked. `Verdicts` holds a
  `Verdict` for each of `comment`, `approve` and `request_changes`.
- `Publish.Proposal` and `PullReview.Draft` are boxes that are gone once it is decided, as `Ask.Form` is.

`useAskState()`, `useAskedQuestion()`, `usePublishState()` and `usePullReviewState()` have the same
facts and actions for a part of your own inside the root. With no parts at all, `useAsk(item)`,
`usePublish(item)` and `usePullReview(item)` are what the roots hold. Call each once for an item, since
what was written is kept in it.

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
`<Artifacts.Panel toolbar={…} files={…} empty={…} />` where the active one goes.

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

## Files

What a session did to its repositories: the changed files, what they are compared with, and the one
being read. The parts of `Files` stand anywhere inside `Files.Root`, and those of `OpenFile` inside
`OpenFile.Root`, which goes in it too. This is a whole page of changes with one line over it:

```tsx
;<Files.Root id={sessionId} filter="changed" className="grid h-full grid-cols-[16rem_1fr]">
  <nav>
    <Files.Compare render={<MyButton />} />
    <Files.Nothing />
    <Files.Tree row={MyRow} />
  </nav>
  <OpenFile.Root empty={<p>Pick a file.</p>} className="flex min-h-0 flex-col">
    <header>
      <OpenFile.Status /> <OpenFile.Note />
      <OpenFile.View value="diff" /> <OpenFile.View value="file" />
      <OpenFile.Edit /> <OpenFile.Cancel /> <OpenFile.Save />
    </header>
    <OpenFile.Code className="flex-1" />
  </OpenFile.Root>
  <Files.QuickOpen />
</Files.Root>

function MyRow({ node, depth }: FileRowProps) {
  return <Files.Item style={{ paddingLeft: depth * 12 }}>{node.name}</Files.Item>
}
```

- **Which files:** `Repos` has a `Repo` for each repository, and `Pulls` a `Pull` for each pull request,
  which shows what it changes. `Filter` lists the changed files or all of them. `Source` says whether
  they are live or a saved copy.
- **Compared with what:** `Compare` opens the choice, which is whole. `CompareAll` goes back to
  everything the session changed. `Comparison` names it in a line, `Count` counts it, `Summary` says it
  in a sentence, and `CompareError` why it could not be measured. A branch or a commit in those words is
  a `code`, and a count a `b`.
- **The history** is `History`, with a `Stop` for the start, each commit and the working tree.
  `useFilesHistory()` has the same stops, and where the pull requests are among them.
- **The list:** `Tree` is one tab stop, walked with the arrow keys, and draws each file and folder with
  the `row` it is given. For a flat list, map the `changes` of `useFiles().repo` and put an `Open` in each.
- **The files open:** `Tabs`, with a `Tab` and a `CloseTab` for each. Without them there is one file at a
  time. `ToggleTree` keeps whether the list is wanted. It is the page's to leave the list out while
  `useFiles().treeShown` is false.
- **The file in front:** `OpenFile.Code` is whole: the text, what changed in it, and the editor.
  `View` and `Layout` choose how it is shown, and `Note` says how an edit stands or why there can be none.
- **`Files.Strays`** has what an agent wrote where nobody would see it, with the way to move it in.

Leave parts out freely. What is open, compared and unsaved is kept by the roots, and an unsaved edit is
asked about before it is thrown away, whatever the page looks like.

`Shuttle.Workspace` is Shuttle's own arrangement. Give `Shuttle.Artifact` or `Artifacts.Panel` your own as
`files`, and it is what a `files`, `changes` or `file` artifact shows.

## Agents

`Agents.Root` holds the agents of the session around it: which are folded away, and which is selected.
`Agents.Rows` draws each one that shows with your `row`, or with a function, and puts nothing around
them, so they can be a tree, a flat list or cards.

```tsx
import { Agents, type AgentRowProps } from '@swirls/shuttle/react'

function MyAgent({ agent }: AgentRowProps) {
  return (
    <Agents.Row agent={agent} style={{ paddingLeft: agent.level * 12 }}>
      <Agents.Toggle />
      <Agents.Item className="data-[selected]:font-bold">
        <Agents.Avatar /> <Agents.Name />
      </Agents.Item>
      <Agents.Activity className="data-[activity=working]:text-green-600" />
      <Agents.Stop />
    </Agents.Row>
  )
}

function MyAgents() {
  return (
    <Agents.Root>
      <Agents.Tree>
        <Agents.All>Everyone</Agents.All>
        <Agents.Rows row={MyAgent} empty="Nobody yet" />
        <Agents.System />
        <Agents.Rows system row={MyAgent} />
      </Agents.Tree>
    </Agents.Root>
  )
}
```

- **`Agents.Tree` is for the keyboard and for assistive technology.** It is one tab stop, the arrow keys
  walk and fold the rows, and each `All`, `Item` and `System` in it is an item of the tree. Leave it out
  for a flat list or cards, and each is a plain button.
- **`Item` opens the agent's timeline**, and `All` goes back to the whole session. `onPick` on
  `Agents.Root` is told of either, for a list in something that closes then.
- **A card that is all one button** is `<Agents.Row agent={agent} render={<Agents.Item />}>`. A button
  cannot hold another, so it has no `Toggle` or `Stop` in it.
- **What a row can say:** `Name`, `Role`, `Icon`, `Avatar`, `Activity` and `EventCount`, which outside a
  row counts everyone's. `Agents.Count` is how many agents there are.
- **`Stop` stops the agent and those under it.** It is not there for one that has ended, for the
  session's own thread, or in a session that is `readOnly`. `data-failed` says it could not be stopped.
- **`System` opens the agents that keep the session's house**, such as the one that learns from it.
  `<Agents.Rows system>` lists them while it is open. Leave both out and they are not shown.

`useAgents()` has the agents and `useAgent()` the one of a row. A `row` is drawn again only when its own
agent changes.

## Events

`Events.Root` holds what happened in the session around it: which events are listed, whose they are,
and the one that is picked. `Events.Rows` lists them. It follows the newest until the reader scrolls up
or picks one, and draws only what is in view.

```tsx
import { Events, type EventRowProps } from '@swirls/shuttle/react'

function MyEvent({ event }: EventRowProps) {
  return (
    <Events.Row event={event} render={<Events.Item />} className="data-[selected]:bg-blue-50">
      <Events.Time /> <Events.Summary /> <Events.Agent />
    </Events.Row>
  )
}

function MyEvents() {
  return (
    <Events.Root className="flex h-full flex-col">
      <Events.Search />
      <Events.Families />
      <Events.Scope />
      <Events.Rows row={MyEvent} className="min-h-0" empty="Nothing yet">
        <Events.Latest />
      </Events.Rows>
      <Events.Detail>
        <Events.Type /> <Events.CloseDetail />
        <Events.Payload />
      </Events.Detail>
    </Events.Root>
  )
}
```

- **Which events:** `Search`, `Families` (a `ToggleFamily` for each, or what your function draws), and
  `ToggleDeltas` for text as it is written. Effects and that text start hidden. For a menu of your own,
  `useEventFilter()` has the same, and does not change with each event.
- **Whose events:** `Scope` says so while they are one agent's, with `Everyone` in it as the way back.
- **Following:** `Follow` turns it on and off, and `Latest`, inside `Events.Rows`, goes back to the
  newest.
- **What a row can say:** `Seq`, `Time`, `Type`, `Family`, `Summary` and `Agent`. `familyColor` has
  Shuttle's colour for each family. A row that is not all one button has an `Events.Item` inside.
- **`Detail` is the picked event.** The same parts go in it, and `Payload` and `Envelope`, which are
  whole: JSON that folds and can be copied.

`useEvents()` has everything, and changes with each event. A row reads `useEvent()`, which does not.

Given `events`, `Events.Root` needs no session, only `Shuttle.Provider` above it: a log of many
sessions, or one kept somewhere else.

```tsx
<Events.Root events={log} labelFor={nameOfAgent} searchText={nameOfSession}>
  <Events.Rows row={Shuttle.EventRow} />
  <Shuttle.EventDetail />
</Events.Root>
```

`startedAt` has their times count from then. Without it each has the time of day. `labelFor` names an
agent from its thread, and `searchText` adds words to find an event by. Give the same functions each
time, since a new one goes through the events again.

`Shuttle.EventRow` and `Shuttle.EventDetail` are Shuttle's own row and details, for a list of yours.

## Cloud machine

Where each person has a machine of their own in the cloud, `Machine` is the way to delete it. It needs
no session, only `Shuttle.Provider` above it, and belongs on the page with their sign-ins. Nothing of it
is there for someone with no machine, or where the host keeps the ones it makes.

```tsx
import { Machine } from '@swirls/shuttle/react'

function MyMachine() {
  return (
    <Machine.Root className="data-[status=kept]:border-amber-500">
      <h2>Cloud machine</h2>
      <Machine.Delete render={<MyButton />} />
      <Machine.Confirm>
        <Machine.Losses />
        <Machine.Cancel /> <Machine.ConfirmDelete />
      </Machine.Confirm>
      <Machine.Outcome />
      <Machine.Unsaved>
        {(work) => (
          <li>
            <Machine.UnsavedName work={work} />: {work.why}
          </li>
        )}
      </Machine.Unsaved>
      <Machine.NextStep />
    </Machine.Root>
  )
}
```

- **`Delete` only asks.** `Confirm` is there while the person decides, and `ConfirmDelete` in it deletes.
  `Losses` says what goes. For a dialog, open it while `useMachineState().confirming`.
- **The work of every session is saved first**, which can take minutes. When any of it is not known to
  be saved the machine is kept: `Outcome` says so, and `Unsaved` lists the sessions and repositories
  it is in, each with `why`. `UnsavedName` is a link to a session, or a repository's name.
  `NextStep` says what to ask an agent for when a repository kept it. It names the commits to save
  and says to do it in a session only that person can open; one of your own should too.
- **`data-status` on the root** says where it stands: `ready`, `deleting`, `kept`, `failed`, `deleted`, or
  `unknown` when it could not be read. Leaving the page does not stop a deletion, and coming back shows it.
- `machineQuery(host)` is what is read, for a page's loader. `useMachine()` is what the root holds.

`Shuttle.CloudMachine` is Shuttle's own, with a dialog.
