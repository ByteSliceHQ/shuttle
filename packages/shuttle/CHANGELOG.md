# @swirls/shuttle

## 0.45.0

### Minor Changes

- 39cf588: Add an unattended headless preview browser (`browse_preview`) for both native Shuttle agents and vendor harnesses, plus per-sandbox image selection for local `microsandbox` sessions:

  - `ShuttleToolbox.previewBrowser` (`access: 'read'`), `ShuttleInstructions.previewBrowser`, `createBrowsePreviewTool`, `ShuttleHost.previewBrowser`, and `defineShuttleAgent({ previewBrowser })` expose `browse_preview` (`open`, `read`, `click`, `fill`, `screenshot`, `together`, `close`) restricted to loopback preview origins and optional `allowedPorts`, with a browser of its own for each agent, backed by `agent-browser` (Chromium by default, `SHUTTLE_BROWSER_ENGINE=obscura` opt-in).
  - Vendor harnesses receive `browse_preview` over Shuttle's stdio MCP server with inline PNG screenshot blocks.
  - `packages/sandbox/Dockerfile.browser` layers `agent-browser` and Chromium onto the base sandbox image so standard coding sessions stay slim; `MICROSANDBOX_SANDBOXES` (`MicrosandboxPolicy` and `microsandboxSpecHeaders`) lets hosts select a per-sandbox image and size locally just as `ARCHIL_SANDBOXES` does on Archil.

### Patch Changes

- 02830f8: Moving a person's Archil sandbox to a new image no longer fails now and then with `aborted` when every file had arrived. The new sandbox hung up as soon as `tar` had read the end of the archive, which could be just before the old one had finished sending. It now reads to the end of what is sent, and a copy that is cut short still fails. An archive that cannot be unpacked now fails with what `tar` said about it. The old sandbox also stops at once, instead of waiting until the move runs out of time, when the new one goes away while its own `tar` is ending.

  The change is in the sandbox's bridge. An Archil sandbox gets it with this release.

## 0.44.1

### Patch Changes

- e1fb96b: A Codex turn ends only when its own agent ends it. Codex can start other agents to help the one it was given, and it reports what they do on the same connection. The first of them to finish ended the whole turn: its report became the turn's answer, and the agent doing the work was stopped halfway. A helper's commands are still shown. What it says, thinks and counts is not passed on as the turn's.

  The change is in the sandbox's bridge. An Archil sandbox gets it with this release; on any other provider, rebuild the sandbox image.

- 5b5f031: Runs on `@swirls/looms` 0.45.1. A host that pins Looms beside Shuttle moves to 0.45.1 with this
  release.

  A session whose turns are stopped three times, or restarted and then stopped, no longer ends for good
  at the next message. A session that has already failed that way stays failed.

- 6593518: A command stopped just before it starts no longer runs for a few seconds first. Stopping a command
  no longer sometimes leaves a small file of its own in the sandbox's `/tmp`.

## 0.44.0

### Minor Changes

- 7d90832: A session opens only for the people its access record names. One with no record, or one that cannot be read, opens for no one and is listed nowhere. Sessions started through `startHeadlessSession` or Shuttle's own routes have a record already. A host that starts a run itself calls `setAccess` first, with `ORGANIZATION_ACCESS` for a session that belongs to the whole organization. Automatic reviews started before this release have no record and stay open to the organization, as they were.
- 7d90832: Reading or editing a session's file goes through one check of its path, which also follows links on the machine. A path or link that leaves the session's worktree answers 400. A host with its own `SessionSandboxStub` adds `readWorktreeFile` and `writeWorktreeFile`.

## 0.43.0

### Minor Changes

- a862c8e: Calls to Archil now have a time limit. A request, a process connection, or a start, attach, kill or resize that Archil never answers fails with an `ArchilTimeoutError` and drops its connection, so one lost answer no longer holds up every session on a machine. Reads are tried again, following a running command is tried again, and a sandbox whose creation was never confirmed is looked up by name instead of being created twice. A command is followed for as long as its own limit lets it run, and reading or writing one file through a connection that goes silent has no limit of its own yet.
- 47f5d7e: People can delete their own cloud machine. `Shuttle.CloudMachine` goes on the page with their sign-ins: it asks for confirmation, says what is deleted, and when the machine is kept lists the sessions and repositories with work that is not known to be saved, each with why, and names the commits to save. It draws nothing for someone with no cloud machine. For a look of your own there are the `Machine` parts and `useMachine()`. `GET /workspace/machine` (`api.connections.machine`) says whether there is a machine to delete, without making or starting it. A host with a sandbox of its own in place of `SessionSandbox` adds `isDeletable()` to it.
- ccf61a9: A session on a vendor agent keeps what people said to it.

  - A message sent while the agent works is read before its turn closes. Before, one that came in a turn that ended in a pull request counted as answered without the agent having read it.
  - A prompt the agent never took, because the session was stopped or the agent failed in its first seconds, is sent again with the next message.
  - In a shared sandbox, the agent's conversation is kept from one turn to the next: the conversation files of Codex and Claude Code (`.codex/sessions`, `.claude/projects`), for each person in each session, at `~/.shuttle/conversations`. No sign-in is kept there, and what nobody has gone on with for 30 days is removed. A host that calls `startAgentRun` itself names them with the new optional `conversations`.
  - An agent that starts a new conversation in a session that has already begun is told what was said so far. `BridgeTurnRequest` has a new optional `recap` for it.
  - A Claude Code turn whose earlier conversation is gone starts a new one. Before, it failed with "claude reported an error".

  The last two are in the sandbox's bridge. An Archil sandbox gets it with this release; on any other provider, rebuild the sandbox image.

- 0f0debc: Disconnecting a person's last coding agent no longer deletes their cloud machine and its disk. It removes the sign-in and stops the machine. Deleting it is its own route, `DELETE /workspace/machine` (`api.connections.deleteMachine`), which has every session on the disk save its work first and keeps the machine, naming the sessions or repositories and why, when any of it is not known to be saved. Files git ignores are not saved, nor are untracked dependencies, caches and build output such as `dist`, whether git ignores them or not. Disconnecting also fails when the sign-in could not be removed, where it used to report success. The sandbox's `destroy()` answers `{ outcome: 'deleted' | 'in-use' | 'kept' }`.

  A save holds the branches named after the session and the one it has checked out, and a session left on a branch of its own is restored on it. A machine with anything else is kept: a commit no save holds, wherever it is, a stash, a tag, changes in another worktree, a repository inside the repository with work of its own, or a merge that is not finished. Commits you amended, or that a rebase replaced or dropped, do not keep it once nothing else leads to them. The answer has the ids of the commits and stashes, and the docs say how to save them. Renaming a branch of the session no longer stops later saves, nor does a store that refuses to remove a branch, and a save runs no hook and pushes nothing but the session's own refs, whatever the repository is set to.

  A session whose machine was deleted, or lost by its provider, now has its last save restored before it works again. It used to start from a fresh worktree, and its next save replaced the saved copy. A save that has not been restored is never replaced. Saves are kept in the store as before, so the version before this one can restore them.

- 070b8ae: A session on a pull request now answers messages that name no agent. Its reviewer is the session's lead like any other: it takes the messages people send, is started again when it fails, on the same pull request and with the messages that were waiting, and the session shows as working only while it works. Such messages used to wait for ever for a lead that was never started, and the session showed as working all the while. `shuttle.agent.spawned` still names it with the role `reviewer`, now with its `generation`. `shuttle.helper.reported` no longer carries `lead`, since a report always goes to the lead. In a session on a pull request that is already open, the reviewer it has becomes its lead and is handed the messages that were waiting. If that reviewer had already failed, start a new review: the session does not know it failed.
- b50d08c: Saving a session's work when it stops is now part of the session. A save that fails is tried again, up to five times over a few minutes, where it used to be tried once and only leave a warning in the Worker's log. The session records what came of it in new events, `shuttle.work.save_requested`, `shuttle.work.saved` and `shuttle.work.save_failed`, and its feed says when its work could not be saved. A move that was waiting for the session to stop is no longer made if the session has started working again, and one that fails is recorded as `shuttle.sandbox.move_failed`.
- 60ba804: Stopping a turn now stops the command it was running, on every sandbox provider. On Archil, Daytona and microsandbox the command used to go on until its own time limit while the stop reported success. The sandbox's `kill(execId)` now needs the command's id and answers `{ stopped }`, `false` when there was nothing to stop, and it fails when a running command could not be stopped. `HostProcess` no longer has a `pid`. A stop waits at most ten seconds for the sandbox to answer. When a command could not be stopped, the session records `shuttle.command.left_running` and says that it may still be running. A host that switches over every session event needs a case for it.

  Removed from what a host can import: `killArgv` from `@swirls/shuttle/sandbox/container-workspace`, the `started` message of `RunnerOutbound` in `@swirls/shuttle/runner-protocol`, and `MemoryWorkspace.resetAbort`. Deploy the Worker before a desktop runner of this version: with an older Worker, the new runner cannot stop a command before its time limit.

### Patch Changes

- 505d181: Saving an edit to a session's file, or moving a session, now answers 503 and changes nothing when the session or its sandbox does not say whether agents are working. A failed answer used to be taken for "nobody is", so an edit could be written, or a session's files carried away, under a running agent.
- cc0dd21: A message that repeats an earlier one word for word ("continue", then "continue" again) reaches a vendor agent. Before, it counted as already read, and the agent was sent an empty prompt. The same goes for a task given to a team member twice in the same words. Sessions already under way go on where they were.

## 0.42.0

### Minor Changes

- cffeaad: Runs on `@swirls/looms` 0.45.0. A host that pins Looms beside Shuttle moves to 0.45.0 with this release.

  - What an agent is thinking streams as Looms' own `agent.turn.thinking_delta`, with the same payload. Shuttle's `shuttle.turn.thinking_delta` is gone, so a host that reads it reads the Looms event instead. The finished thought is still `shuttle.turn.thought`.
  - A step's worker gets its secrets in the answer to its first call, one fewer call before the step runs.
  - `issueRunGrant` can give someone a named view of a run instead of its whole log.

- 0dfc5d6: Shuttle's own agent no longer answers from a placeholder when it has no model key.

  - With no key from `credentials.modelKey` or `OPENROUTER_API_KEY`, and no adapter from the `llm` port, a turn says that the agent needs a model key and what to do. For offline development, set `SHUTTLE_LLM=stub` to get the old placeholder back.
  - Switching a session, or the default for new sessions, to Shuttle's own agent without a key answers 400 with the reason. `LlmModel` has a new `unavailable`, and the agent picker shows the agent as needing a model key. `HarnessSwitcher` takes `unavailable` and `onOpen`.
  - An empty string from `modelKey` now counts as no key.
  - A session switched to another agent keeps the right name on each message. Before, a reply from Shuttle's own agent went by the vendor agent that had run before it, and earlier messages took the new agent's name. Feed items have `ranBy`, `useConversation().identity` takes the row as a second argument, and `SessionFeed.vendorAgents` holds null for a thread Shuttle's own agent ran last.

- e4c7509: A person's own Archil sandbox moves to the deployment's current image. Before, it kept the image it was first made from, so tools added to the image later were missing in it. Now, the next time it is used after it has stopped, a new sandbox is made from `ARCHIL_IMAGE`, the person's home and `/workspace` are carried to it straight from the old one, and the old one is deleted once every byte has arrived. Sign-ins, uncommitted work and repositories are kept; packages installed outside those two directories are not. A sandbox that is running is left alone, and a replacement that fails leaves the person with the sandbox they had.

  An idle Archil sandbox is stopped after its idle time again. When its Durable Object had been put away in the meantime, the alarm took the sandbox for just used and set itself again, so the sandbox ran until Archil paused it at the 24-hour limit.

  Every person's sandbox made before this release is replaced the first time it is used after it has stopped, since it does not record its image.

  A person's sandbox can now have another name than `archilSandboxName` gives. A host that looks one up at Archil lists by `personalSandboxLabels(name)` and picks with `currentPersonalSandbox`, both from `@swirls/shuttle/sandbox/archil-personal`. In `@swirls/shuttle/sandbox/providers/archil`, `AlarmStorage` is now `MachineStorage` and also needs `get` and `put`, which a Durable Object's storage has.

## 0.41.2

### Patch Changes

- 325c99a: A sign-in code pasted for Claude Code or Antigravity is removed from the sandbox as soon as the sign-in has read it. Before, it stayed in a file in the run's directory. A code sent twice, or after the sign-in ended, is removed too.

## 0.41.1

### Patch Changes

- 38036bf: Runs on `@swirls/looms` 0.44.1. A host that pins Looms beside Shuttle moves to 0.44.1 with this release; nothing else changes for it.

  Looms 0.44.1 gives a Cloudflare Queue send 15 seconds to be answered, then sends the same attempt again. Before, a send that was never answered held up its run for 15 minutes.

## 0.41.0

### Minor Changes

- f7d50b9: Runs on `@swirls/looms` 0.44.0. A host that pins Looms beside Shuttle moves to 0.44.0 with this release; nothing else changes for it.

  A session now rides out an outage of what it depends on. Work the queue refuses is sent again for about an hour instead of failing within seconds, and a session's events are delivered for as long as it takes instead of being given up on after about two minutes.

## 0.40.6

### Patch Changes

- 7929888: Runs on `@swirls/looms` 0.43.6. A host that pins Looms beside Shuttle moves to 0.43.6 with this release; nothing else changes for it.

  Looms 0.43.5 fixes a retry, timer or delivery on Cloudflare that could come 5 to 50 seconds late, or not at all, when an alarm fired on the exact millisecond it was set for. Looms 0.43.6 fixes a canceled run that kept asking its finished child runs to stop until the host refused the calls.

## 0.40.5

### Patch Changes

- c6002b0: Runs on `@swirls/looms` 0.43.4. A host that pins Looms beside Shuttle moves to 0.43.4 with this release; nothing else changes for it.

  Looms 0.43.4 fixes a step that could sit for a minute or more before it ran. A worker that took the step before the host had heard that its send went through was turned away, and the step was only sent again after a timeout.

## 0.40.4

### Patch Changes

- 50b934c: Runs on `@swirls/looms` 0.43.3. A host that pins Looms beside Shuttle moves to 0.43.3 with this release; nothing else changes for it.

  Looms 0.43.3 fixes two problems with runs that launch other runs. A run no longer waits forever for a child that finished before the wait for it was recorded. Canceling a run also cancels a child it was in the middle of launching.

## 0.40.3

### Patch Changes

- 0aaedd9: Runs on `@swirls/looms` 0.43.2. A host that pins Looms beside Shuttle moves to 0.43.2 with this release; nothing else changes for it.

  Looms 0.43.2 recovers a run whose Durable Object has lost its alarm. The object still took the alarm as set, so nothing fired, its projectors were not delivered to, and a finished session could read as running for good. An alarm that is past due is now set again the next time the object is called or its run is written to.

## 0.40.2

### Patch Changes

- 4bf851d: Checkpoint recovery and session restore now return the latest file contents after a same-size edit that follows staging. Workspace diffs show that edit instead of the older staged content.

## 0.40.1

### Patch Changes

- 6303bc8: One failed read of `GET /capabilities` no longer leaves a session without its workbench until the
  page is reloaded. The failure was kept as if the backend had not said what it serves.
  `host.capabilities()` now rejects when the backend could not be reached or answered with an error,
  and asks again the next time. `capabilitiesQuery` retries by your query client's own rules, with the
  HTTP status on the error. A backend with no such route still answers `null`. If you call
  `host.capabilities()` yourself, handle the rejection.

## 0.40.0

### Minor Changes

- 051e10a: A person's answer to a Codex or Claude Code question always reaches the agent. It was handed to the
  run once, from memory, and lost when the sandbox could not be reached or no turn was following the
  run at that moment. It is now kept in the session's storage until the agent has it. With Looms
  0.43.1 it also gets there while the agent works, where it had to wait for the turn to end.

  An agent that changes several repositories gets each of them published. Codex and Claude Code could
  propose a pull request for each, and only the last was kept: they are now asked about one after
  another. `propose_pull_request` takes one `repo` for each call and no longer takes `repos`, of which
  only the first was ever published.

  What a published branch became is said in words, where the session showed the raw result.

## 0.39.0

### Minor Changes

- 5c9de3b: A session's agents and its event history come in parts with no look of their own. `Agents` has the rows, folding, what each agent does and the way to stop it, for a tree, a flat list or cards. `Events` has the list that follows the newest, the search and the filter, whose events they are, and the details of one. Given `events`, `Events.Root` shows a log that is of no session. `useAgents()` and `useEvents()` have what they know. See `docs/parts.md`.

  `Shuttle.Agents` and `Shuttle.Events` are made from them and work as they did. These are no longer exported by themselves:

  - `SessionAgents` and `SessionEvents` are `Shuttle.Agents` and `Shuttle.Events`.
  - `EventRow` is `Shuttle.EventRow`, inside an `Events.Root`. It takes the whole `event` and no longer `selected`, `onSelectSeq`, `startedAt`, `timeMode` or `threadLabel`: the root has the picked event, and takes `startedAt` and `labelFor`.
  - `EventInspector` is `Shuttle.EventDetail`, inside the same root. It shows the picked event, so it takes only a `className`.

- 10a9ae2: The message box comes in parts with no look of their own. `Composer` with `useComposer` is a message box for any page, also at `@swirls/shuttle/react/composer`, which loads nothing else of Shuttle. `SessionComposer` adds what a session has to it: mentions, who a message is for, signing an agent in, and the agent and model pickers. `Shuttle.Composer` is made from them and works as it did. Its `@` menu and its choice of who a message is for are also `Shuttle.MentionMenu` and `Shuttle.RecipientPicker`, for a message box of your own.
- 10a9ae2: A page can now make a conversation of its own from `Conversation` and `Message` parts, which carry no styles, or replace single kinds of row with `<Shuttle.Conversation rows={…} />` and keep Shuttle's for the rest.
- 5c9de3b: A session's files can be put together from parts. `Files` has the repositories, the pull requests, what is compared, the list and the files open, and `OpenFile` has the file being read: how it is shown, editing it, and saving. `useFiles()`, `useFilesHistory()`, `useFilesSource()` and `useOpenFile()` have what they know. Give an arrangement of them to `Shuttle.Artifact` or `Artifacts.Panel` as `files`. See `docs/parts.md`.

  - `Shuttle.Workspace` is Shuttle's own arrangement, and what `Shuttle.Artifact` shows unless given another.
  - `Artifacts.Panel` with no `files` shows them with no look at all. Give it `files={<Shuttle.Workspace />}` for Shuttle's.
  - The `render` of an artifact type is given `files`.

- 10a9ae2: A session's header and its browser can be put together from parts, so a page can lay them out in its own way. `Header` has the title, the trail out of an agent's timeline, the status, the pull requests, the menu and the rest. `Browser` has the address, the page's width, the Comment button and the page itself, anywhere inside `Browser.Root`. `useBrowser()` and `useSessionPulls()` have what they know. See `docs/parts.md`.

  - `Shuttle.SessionHeader` no longer takes `title`, `events` or `shortcuts`. Put a header together from `Header`'s parts instead, or give `menu` to change only its menu.
  - `Shuttle.SessionLayout` no longer takes `title`. It takes `header`: what stands in the header's place, or `null` for none.
  - `Shuttle.Artifact` and the `render` of an artifact type no longer take `address`, and the `ArtifactAddress` type is gone. They take `toolbar`. `address="editable"` is now `toolbar={<Shuttle.BrowserBar />}` with `empty={<Browser.Start />}`, `address="hidden"` is `toolbar={<Shuttle.PageBar name={null} />}`, and `address="fixed"` is what you get when you leave it out. `toolbar={null}` is no bar.
  - `SessionHeader`, `SessionLayout` and `SessionArtifacts` are no longer exported by themselves. Use `Shuttle.SessionHeader`, `Shuttle.SessionLayout` and `Shuttle.Artifacts`.

- 5c9de3b: The cards that answer an agent's questions come in parts with no look of their own. `Ask` is a question to answer, `Publish` is a proposal to publish and what came of it, and `PullReview` is a review to submit. `useAsk`, `usePublish` and `usePullReview` have the state and the actions alone, so a page can publish from a card of its own. `Shuttle.QuestionCard` is Shuttle's card for any of the three. See "Questions" in `docs/parts.md`.

  - A pull request approved with its title left empty takes the title that was proposed, or the session's own, and no longer "Shuttle changes". `fallbackTitle` on `Publish.Root` gives it another.
  - `AskUserForm` and `PullPublishCard` are no longer exported. Use `Shuttle.QuestionCard`, or the parts.

- 10a9ae2: `onOpen` on `Shuttle.Session` lets a page decide where things open. It is told what a person asked to see (an artifact, or an agent's events), and the session then opens none of its own tabs or panes, for a press or by itself. A page that wants the tabs and draws them its own way reads `useArtifactTabs()` and shows the active one with `Artifacts.Panel`.

### Patch Changes

- 10a9ae2: Code in messages and in the file and diff viewers follows the page's `color-scheme`, so a light page gets light code. A dark page needs `color-scheme: dark`, which `theme.css` sets.
- 5c9de3b: A diff goes by the page's `color-scheme` and not by the computer's, so its code can be read on a page that is always light or always dark.
- 10a9ae2: A person's name sits at the edge of their message, with the time and Copy appearing beside it on hover, and long unbroken text wraps inside the message.
- 5c9de3b: The card for submitting a review begins with the summary and the verdict the agent proposed. It began with the question itself as the summary, and "Comment".
- 5c9de3b: Text boxes are clear on a light page. They were darkened for a dark one whatever the page's `color-scheme`.

## 0.38.0

### Minor Changes

- 46ede06: The Browser artifact has one bar. With an address bar, its Comment button, and a workspace file's source and download, are at the end of that bar. A second bar with the marking tools shows only while they are out. Pressing Comment again puts them away when nothing is marked.
- 3edb60f: A session's message box and conversation are quieter, and take their width from the pane they are in.

  - The message box is one line that grows, with small buttons in its bottom row and one round button at the end. That button sends, and while an agent works and nothing is written it stops the agent. The context meter sits in the same row. "Ask without interrupting" is an icon until it is on, "Interrupt and send" shows once there is something to send, and choosing who a message is for shows only where there is more than one agent to choose.
  - An empty box says who it reaches, such as "Message the engineer…". `composerAffordances(team).placeholder` is those words.
  - The line under the box is left out when it has nothing to offer: a host with one model and no other agents gives it no model picker, and `context={null}` on `Shuttle.Composer` leaves out what the session works from. Before, `null` stood for the default.
  - The brief a session starts from shows its first two lines, with "Show all" where there is more.
  - The Browser artifact and `Shuttle.PreviewFrame` show one Comment button until someone marks the page. Inspect, draw, the screenshot and the page's context come out with it, and go away with Esc, Browse or Clear when no marks are left. For a workspace file, its source and its download are on that same bar, and the row that repeated the file's name is gone.
  - Two new tokens, `--icon` and `--placeholder`, colour the box's buttons at rest and the words of an empty one. A host that sets its own colours sets them under `:root` with the rest.

## 0.37.0

### Minor Changes

- 3d9c795: An agent's history tools read only its own session. `session_status`, `query_events` and `friction` refuse a `runId` other than the session or its reflection, where before they read any run whose id they were given, in any organization. `run_tree` lists the session's own runs and no longer takes a `correlationId`. A session pointed at with `@` still reaches the agents as a digest, checked against what the sender may open.

## 0.36.0

### Minor Changes

- d547348: An agent in a long session keeps sight of what it was last asked for. A helper's report and the plan a host gives are marked as reports, so they no longer take the place of the person's latest request when the conversation is summarized. `session_status` returns that request as `latestRequest` beside the task the agent started with, and `query_events` leaves billing events out unless `typePrefix` names them.
- d547348: Shuttle runs on Looms 0.43.0. A long session's log is read a page at a time, so reading its status no longer runs the session out of memory, and a summarized conversation keeps what the agent was asked to do. A host that installs Looms beside Shuttle moves to the same version.

## 0.35.0

### Minor Changes

- 234492f: A model that thinks in circles is stopped. Some reasoning models, asked to review work with nothing
  wrong in it, went over the same ground for minutes in one turn. A turn that has thought for 16,000
  characters without replying is now ended, and the model answers from what it had already settled.
  Models that run at high reasoning effort have no limit. A host that brings its own model adapter
  does the same by wrapping it in `boundedThinking` from `@swirls/looms/agent`.
- 234492f: Agents make the tool calls they already know they need in one reply, and the engineer recruits a review only where there is a change to propose.

  With no repository linked, the engineer still recruited a fresh-context review, which more than doubled how long a session took. It now checks such work by running it, and recruits a review there only when someone asks for one.

  A declared agent's `instructions` are given `publishes`, whether the session has a repository to publish to, so an agent can be told only what is true of its session.

- 234492f: Shuttle runs on Looms 0.42.0, which keeps a model's thinking with its messages. A host that installs Looms beside Shuttle moves to the same version.
- 234492f: A model that thinks between tool calls is given its own earlier thinking back.

  Shuttle's agents dropped it after every reply, so a model such as DeepSeek or Claude started each turn from its tool results alone. It is now kept on the message and sent back the way the provider sent it. A turn's usage also says how much of it the provider's cache served and how much went on thinking, when the provider reports it.

### Patch Changes

- e443f48: A command in an Archil sandbox no longer fails with `socket closed` when its connection goes away just as Shuttle sends to it. The command is followed again on a new connection, and input that had not been sent is sent there. If the connection goes away after part of a command's input was sent, the command now fails with an error that says so, since Archil does not report how much of it arrived.
- 234492f: Diagnostics after a write come back at once, and the sandbox image's agent bridge starts under Node.

  Where the generated bridge is synced into a sandbox, every write of a TypeScript file waited five seconds for the language server and got no diagnostics. The bundled command started a second language server inside itself and never exited. In an image built from the bridge's own files, neither the bridge nor the diagnostics command could start at all, because their imports had no file extension.

## 0.34.1

### Patch Changes

- 37ecd55: An agent waiting for a helper reads its report as soon as it arrives.

  Agents slept in the shell until a helper was done, which held their turn open and left a finished report unread for minutes. They are now told to end their turn, which the report wakes, and the `bash` tool refuses a command that does nothing but sleep for more than ten seconds. A command that also checks for something still runs.

## 0.34.0

### Minor Changes

- 295bfb8: A session can build on what lands after it starts, and marks on a page reach a host's message box by themselves.

  `refreshHeadlessDefaultBranches(host, runId, acting)`, and `refreshDefaultBranches` on `headlessSessions(host)`, fetch each linked repository's default branch into a session's sandbox as `origin/<branch>`. Agents hold no credential, so a host that lands something while a session is open calls it before it tells the session to merge. It answers `refreshed` and `failed` per repository.

  What a session merges from its default branch is no longer counted among its own changes: its changes and its pull requests are measured from the newest commit of the default branch it holds.

  `onMarks(marks)` on `Shuttle.Artifact` and `Shuttle.PreviewFrame` is told the marks on a page as the person makes them: the message they would be, how many there are, the image of a drawing once it is captured, and a `clear` to call once they are sent. It is told null when none are left. An artifact type of the host's own is given `onMarks` too.

## 0.33.0

### Minor Changes

- 4ca978a: The Browser artifact is a session's preview, and any artifact can be shown outside a session.

  When an agent opens a page with `open_preview`, a Browser tab opens on it by itself and follows when the agent opens another. A browser tab the person pointed somewhere themself is left alone, and one they close stays closed until the next page. A workspace file is read again every few seconds while the session works. The page is not drawn again under a person's marks: it stays as it is while they mark it and says when there is a newer one.

  `Shuttle.Artifact` shows one of a session's artifacts on any page under `Shuttle.Provider`, with no `Shuttle.Session`. A `browser` follows the pages the session's agents open. Its `address` is `fixed`, `hidden` or `editable`, and `onSend(text, image?)` hands what a person marked to the host, for a message box or an agent of its own. An artifact type of the host's own is given `send`, `open`, `address` and `empty` beside what it had.

  `plan` is an artifact kind of Shuttle's own: the session's steps as a tab, or on any page with `<Shuttle.Artifact id={runId} kind="plan" />`. `planStanding(items)` counts how many are done.

  An embedded browser without an address bar keeps its controls beside the preview tools, in one bar over the page.

  `focusArtifact` on `Shuttle.Session` brings an artifact forward: the page a link named, or a tab a host's own button shows.

  `useRunSteps(runId, limit?)` gives the last few things a session's agents did, each in a few words, live. `previewAddress` and `previewName` are exported from `@swirls/shuttle/react`.

  Breaking: `Shuttle.SessionPreview` and `SessionPreviewProps` are gone. Use `<Shuttle.Artifact id={runId} kind="browser" />`; a comment no longer goes to the session by itself, so pass `onSend`.

## 0.32.0

### Minor Changes

- c9a54c1: A session's progress is one typed snapshot, and its agents can write a plan and open previews. `SessionProgress` (`version: 1`, in `@swirls/shuttle/core/session-progress` with its Effect schemas and the reducer `reduceSessionProgress`) holds the session's activity, its open question, its pull requests and changes, the pages its agents opened, its agents and its plan. The engine folds it for every session and keeps it in the run's storage. A host takes it with the new `ShuttleHost.progress`, which is called with the snapshot and the parts that changed, only when it changes, or reads it with `headlessProgress(host, runId)`. The call is made with where the session stands at the end of its log, so a log read from its start makes one call and not one for each stretch of its history, and a call that fails is made again a few times before it is left for the session's next event. `SessionOutcome` now has an Effect schema (`SessionOutcomeSchema`) beside its type.

  Agents hold two new tools. `update_plan` writes the session's plan, the whole list each time: `{ id, title, status, detail? }` with `status` one of `pending`, `in_progress`, `completed` or `cancelled`. `open_preview` shows the person a server in the sandbox by its port (with a `path` for a page other than the root) or an HTML file in the worktree, after checking in the sandbox that the port answers or the file exists. Shuttle's own engineer holds both (`shuttle.plan` and `shuttle.preview` in a host's toolbox, with the `shuttle.plan` and `shuttle.openPreview` instructions), and a vendor agent gets them from the bridge's MCP server: every vendor agent `open_preview`, the one that runs the session `update_plan`. A vendor agent's plan and previews are recorded while its turn runs, and its `update_plan` is answered with the plan as the session recorded it. The standing instructions tell an agent with `open_preview` to use it in place of telling the person to press a port; an agent without it is told what it was before. The session records `shuttle.plan.updated` (`items`, `by`, `source`, `revision`), `shuttle.plan.refused` (`by`, `reason`) and `shuttle.preview.opened` (`port` and `path`, or `file`, with `by`), so anything that goes through every session event needs a case for all three.

  A headless start takes `plan`, the steps the host lays out. The session's lead is told them with their ids when it starts, on Shuttle's own harness or a vendor one, and every answer to `update_plan` is the plan as recorded. An agent can add steps and move the host's along, but cannot remove or rename one of the host's, and a write that would leave more than 50 steps once the host's are put back is refused. `setHeadlessPlan(host, runId, items, acting)` replaces the plan later, and the lead is sent the new steps as a message. `headlessSessions(host)` gains `progress` and `setPlan`.

  In `@swirls/shuttle/react`, `Shuttle.SessionPreview` shows what a session's agents opened on any page under `Shuttle.Provider`, with no `Shuttle.Session`: a sandbox port, or an HTML file read from the worktree and read again as the session works. A comment made on the page is sent to the session as a message with its screenshot attached. `useRunProgress(runId)` gives the snapshot outside a session view and `useSessionProgress()` inside one, and `useSession().progress` holds it too. `Shuttle.PreviewFrame` takes `file={{ name, html }}` in place of `src` for an HTML file with no server, and its `onSend` is now optional. `previewUrl` is exported. In the conversation, a message links to the pages its agent opened with `open_preview`, and is read for the ports it names only when it opened none. `PreviewFrameOptions` no longer has `src`: the page is `PreviewSource`, a `src` or a `file`.

  A vendor agent's turn request can carry `shuttleTools.updatePlan`, `shuttleTools.openPreview` and `worktree`, and the bridge reports `plan_updated` and `preview_opened` events. The sandbox gains `sendPlanAnswer`, which hands a run what the session made of a plan its agent wrote. A sandbox running an older bridge ignores the new flags, so its agents are told about tools they do not have until the bridge is replaced.

## 0.31.0

### Minor Changes

- aa7d7d9: A host can declare the agents its sessions run on. `defineShuttleAgent` declares an agent from its instructions and tools, both written from what Shuttle gives every agent: its standing instructions and its own tools for the run, each marked as reading or writing. `defineTeam` declares a team: a lead, the members it hands work to (none for a team of one), and optionally an `aside` that answers questions beside the work. `ShuttleHost.teams` lists the teams a host offers and `defaultTeam` names the one a session starts on, and a session on a pull request runs on the team named `review`. The session's permissions now go by what an agent was declared with (`readOnly`, its harness, whether the turn limit applies) rather than by its name, so they hold for a host's agents too. A session records the team it starts on, so it keeps that team when the host's default changes.

  A host that declares no teams gets Shuttle's own, named `engineer` (`SHUTTLE_TEAM`), in place of the conductor, workers, intake and narrator Shuttle ran before: one engineer (`engineerAgent`) that does the work itself, holds the file, shell, browser, sharing, asking and history tools (and the pull request tools where the session has a repository), recruits its own helpers and hands work to the vendor agents the person has connected, with `asideAgent` answering questions beside the work. Shuttle's agents are exported for a host that builds a team from them; there are no team presets, and the conductor and narrator agents are gone. An agent declared with `recruit: true` holds `recruit`, which has the session start a helper with a fresh context for one task. The call answers at once and the helper works beside its recruiter, whose turn goes on or ends: a message sent while a helper works is read by the lead before the helper is done. The helper's report reaches the recruiter later as a message that begins `[Report from`, which wakes it when its turn has ended. A session runs at most eight such agents at once, a stop that reaches the lead cancels them all and they report nothing, and a session with a helper at work reads as working. The helper is told what its recruiter says it is for, holds only tools its recruiter was declared with (never `ask_user` or the pull request tools), is held to the session's permissions and cannot recruit. `read_only` on the call gives a helper that can read files and diffs and nothing else, so it cannot run commands. A lead that recruits also holds one `recruit_<member>` tool per member of its team.

  Intake is gone, and with it the TypeSafe Jev evaluator, `TYPESAFE_AI_API_KEY` and `JEV_MODEL`. Every message goes to the lead as the person wrote it, without interrupting its turn, and the lead decides what it is. There is no brief any more: the agents work to the session's goal and the messages people send, the `brief` projection is gone, and a lead started again is given the messages people sent since the goal. Another session's message that points at this one quotes those messages ("Asked since") in place of a brief. "stop" still stops the work, and a message a person addressed to an agent or marked as a kind goes where they said; one marked as a question is answered beside the work by the team's `aside` when it has one, which is told the session's goal and the latest messages people sent the work, and by the lead when it has none. A session records `shuttle.message.dequeued` as it takes a message off its queue, in place of `shuttle.intake.started` and `shuttle.intake.bypassed`.

  `startHeadlessSession` takes a `team` for one session and refuses a name the host does not offer. In a session on a vendor harness, a lead declared by its instructions has them sent to the vendor agent.

  The API carries a host's teams to a page. `GET /workspace/teams` lists the teams a new session can start on and the default. `GET /sessions/{id}/agents` is the team one session runs on: its name, label, whether it has an aside, and its agents, each with a name, label, description, harness and role (`lead`, `member`, `helper`, `aside` or `reviewer`). `POST /workspace/sessions` takes an optional `team` and refuses a name the host does not offer. The session's work projection labels agents by the session's team, with the roles `lead`, `member` and `aside` (they were `conductor`, `worker` and `narrator`), and `work` is no longer exported: `shuttleSession` makes it for its teams, and a turn-limit notice and a restarted lead's prompt name the agent they are about.

  The React parts read the session's team instead of a fixed table of names. A thread is named and described as its team declares its agent, and `createShuttleHost({ agents })` gives a host's own agents an icon and a colour by name. The message box has no kinds to pick and no starter examples (`showExamples` is gone): a sent message shows who it went to, and with an aside on the team the box offers "Ask without interrupting". A message is addressed with `@` and one of the team's member names. `useSession()` gives the team as `team`. `useStartTeam`, `TeamPicker`, `offeredTeamsQuery`, `teamSummary` and `composerAffordances` are exported for a page that starts sessions, and `startWorkspaceSession` takes a `team`.

  The vendor agents a session's lead may hand work to (`Team` in `@shuttle/api`) are now only `codex`, `claudeCode`, `cursor` and `antigravity`: `workers` and `preset` are gone with `TEAM_PRESETS` and `TeamPreset`, and the team menu no longer offers Shuttle workers or roles. `shuttle.team.changed` now always carries all four, and `cursor` and `antigravity` are no longer optional. The `reroute` signal, the React `reroute` helper and the `shuttle.reroute` and `shuttle.brief.amended` events are gone. In the React session feed, `narrators` and `narratorFor` are now `asides` and `asideFor`, `brief` and `classifying` are gone, `goal` holds what the session was started to do, and `currentBrief` is gone: the context chip under the message box shows the goal. `ContextCategoryId` says `goal` where it said `brief`.

  A tool call still waiting for its result when its turn is stopped, or its thread ends, now shows as stopped instead of running. `ToolCallItem.status` gains `stopped`, and `ShuttleHost` in the React package gains `agents`, so a host object built by hand needs both handled.

  In the React parts, a call that recruits carries the agent it started as `ToolCallItem.helper`, with whether it is working, finished, failed or cancelled: the call's row shows that agent and its state, not that the call was answered, and a call the session refused shows as failed with the reason. A helper's report is a row of its own in the conversation, from the helper, folded to one line until opened: the session feed gains the item kind `report`, so code that goes through every kind of `FeedItem` needs a case for it. The session's agents tree and timelines put a helper under the agent that asked for it, though the session starts it: `useSession().root` is that tree, and the feed's `recruiters` says whose each helper is.

  A session now records `shuttle.agent.spawned` for each agent it starts itself, with the agent's name and its role (`lead`, `reviewer`, `aside`, `helper` or `member`), in place of `shuttle.conductor.spawned` and `shuttle.narrator.spawned`. Anything outside Shuttle that read those from a run's log must read `shuttle.agent.spawned`. Each `agent.reply` is followed on the same thread by `shuttle.agent.replied`, the same reply's `turn`, `status` and `replyTo` beside its `threadId`. Recruiting records `shuttle.helper.requested` (an agent asked the session to start one), `shuttle.helper.refused` (the session did not, and why) and `shuttle.helper.reported` (one ended and its report was passed on, with the `messageId` of the message that carries it); a `helper` or `member` the session started carries `toolCallId`, `recruiter` and `output` on its `shuttle.agent.spawned`. Stopping an agent's turn (`POST /sessions/{id}/stop`, `stopHeadlessSession`) now also tells the session, as `shuttle.turn.stop.requested`: a stop of the lead, or of the whole session, cancels the helpers and members the session started for it, and none of them reports, so nothing wakes the lead behind the stop. A host that signals `agent.turn.stopped` itself sends `stopRequested` with it. Session event consumers must accept all six new events. Only a lead recruits: a team whose aside is declared with `recruit` is now refused.

  A session's reflection run now starts when the session first goes quiet after a message beyond its goal: once the lead has answered the latest message it was handed, nobody it handed work to is still working and no report is left for it to answer. An answer to a helper's report is not an answer to a person, so it starts none. Before, it started as soon as the first such message was routed, which on a team whose lead does the work itself was while that work was still going on.

  Saving a file to a session (`POST /sessions/{id}/sandbox/write`) is now refused with a 409 until the session has its worktree, which is made when an agent first works in it. Before, the write made a plain directory where the worktree was to go, and the session never got one: no git, no diff and an empty file list.

  Sessions started before this release no longer load: their logs hold events that are gone, and their saved state uses the earlier names.

- c617af5: The message box interrupts and takes messages back, as agent tools people use elsewhere do. Enter sends a message for the agent's next step. Cmd/Ctrl+Enter, or the interrupt button shown while an agent works, stops what it is doing and sends at once. An agent CLI reads a message only when its run ends, and the box says so.

  A message no agent has been asked to read yet shows "Not read yet", with Edit and Withdraw. Withdraw takes it back, from the session or from the agent it waits for; Edit takes it back and puts it in the box to change. `POST /sessions/{id}/withdraw` does the same for a host, and `shuttle.message.withdraw.handled` records what became of it.

  `@shuttle/core/session-events` exports `SessionEvent`, every event a session records typed by its catalog, and `decodeSessionEvent` to decode one.

- 5796cb6: Shuttle runs on Looms 0.40.3. A model's reply that reaches the output limit no longer ends the agent's work as if it were the answer: Shuttle's model adapter says why each reply ended, and Looms has the model go on, up to twice in a row, then fails the exchange. Looms records each cut-off reply as `agent.turn.cut_off` in the session log. An approval decided with Looms' new `revise` outcome is not an approval: a pull request gate it decides does not publish, and the events view says the approval was sent back for revision.
- c617af5: Shuttle runs on Looms 0.41.0, which decodes events to their catalog types, lets a person withdraw a message an agent has not read yet, and drops a tool result that arrives after an interruption closed its call.
- e7448e9: The session and reflect catalogs are exported from `@swirls/shuttle/core/session` and `@swirls/shuttle/core/reflect`, and `@swirls/shuttle/core/session-events` exports `SessionEvent`, the typed union of every event a session's run records, with `SessionEventOf<type>`. Every reducer writes its state type, so a key the state does not declare is a type error.
- 8a6d5ad: A session's events are read typed end to end. The feed, the activity fold, the event list, mentions, the pull request card and the workspace's activity all decode each event by the catalog that declares it and switch on its type, in place of reading fields out of JSON. An event that does not decode is left out.

  A session's start input has one schema, `SessionInputSchema` in `core/session`, which Looms checks at launch and the session's thread and feed both read. The session's wait tags have one too, `SessionWaitTagSchema`, and the event that woke a wait is decoded with `decodeSessionEventInput`.

- d9d27de: Vendor agents now take a person's message while they work. A message sent without interrupting reaches a Codex or Claude Code agent at its next step, inside the turn that is running, and the session records `shuttle.steer.delivered` (`messageId`) on its log the moment the agent takes it: the message shows read, a withdraw of it is refused, and the turn reports it in Looms' `deliveredMessageIds`, so the agent takes no extra turn for it. Cursor and Antigravity cannot take a message mid-run: theirs waits, and the agent's next turn starts with it. `GET /sessions/{id}/agents` says which agents can, as `midRunSteer` on each agent (`TeamAgent.midRunSteer`); the message box offers to interrupt instead only when the lead's is false. Interrupting a vendor agent to send a message stops its run and resumes the same vendor conversation with the message.

  Every agent asks the person questions the same way. `ask_user`, for Shuttle's own agents and for vendor agents (from Shuttle's MCP server), takes one to four questions, each with a short `header`, the `question`, two to four `options` (`label`, `description`) and `multiSelect`; it no longer takes a `title`. The session raises one approval gate for it, and the agent waits for the answer; stopping a vendor agent's run ends its wait. The question card shows each question's options to choose from and room to answer in the person's own words, and the decision's payload is `{ answers: [{ question, selected, other? }] }` in place of `{ answer }`. `answerQuestion` in the React package takes those answers, or null to leave the decision to the agent.

  The shape is defined once in `@swirls/shuttle/api`: `AskUserInput`, `AskUserAnswers`, `askUserGate` (the gate for a set of questions), `AskUserGateQuestions` and `ASK_USER_SCHEMA_KEY` (to read the questions back from a gate's form schema), `askUserTextAnswers` (an answer in words to every question) and `askUserAnswerText` (the answers as the session shows them). A headless session's `SessionQuestion` carries the questions as `asks`, and `answerHeadlessQuestion` takes `{ answers }` as well as `{ text }`, which now answers every question as "Other".

### Patch Changes

- aa7d7d9: Changes to one file in a sandbox now happen one at a time, in the order they were asked for. An agent that made several edits to a file in one turn could lose all but one of them while every call reported success.

## 0.30.0

### Minor Changes

- 21b2146: Add `Shuttle.PreviewFrame` to `@swirls/shuttle/react`: the Browser tab's Quilt frame and screen sizes on their own, for a host showing a preview page outside a session. It takes a `src` on a preview origin that serves the Quilt bridge and needs no session, backend or `Shuttle.Provider`, only a `TooltipProvider`. The person inspects, comments, draws, browses and takes screenshots as in the Browser tab, and `onSend(text, image)` receives the numbered marks, element descriptions and chosen page data, with a PNG when the screenshot stays attached; return `false` to keep the marks. `width` (with `onWidthChange`) controls the width in place of the built-in fit, tablet and phone buttons, and `toolbar` and `className` fit it into the host's page. A host with its own postMessage protocol passes `messageSchema` (any Standard Schema, such as a zod schema) with `onMessage`, and posts with `post` on the `ref` handle (`PreviewFrameHandle`), both limited to `src`'s origin. Also exported: `PreviewFrameProps`, `PreviewFrameHandle`, `PreviewMessageSchema`, `PreviewSend` and `previewSizes`. The Browser tab behaves as before.

## 0.29.0

### Minor Changes

- e050825: Retire the App preview tab and the Web app starter in favour of the Browser tab. The Browser tab now opens a workspace HTML file in a sandboxed frame with Quilt inside, so it works without preview hosting and lists the workspace's HTML files when nothing is open. It adds Fit, tablet and phone widths, and a findings bar for console errors, failed requests, sideways scrolling and unlabeled controls that can be added to the draft. Quilt's report carries the overflow and unlabeled checks, so agents see them in `inspect_browser`. Breaking: `appBrief` is no longer exported, `servesPreviews` takes whether the backend serves previews, and `connectQuilt` takes null for a sandboxed document.

## 0.28.1

### Patch Changes

- 4824d01: Archil sandboxes run the agent bridge of the Shuttle release that drives them. A person's sandbox, or one stopped and started again, kept the bridge of the image it was made from, so its agents missed newer tools such as `inspect_browser`. Each time the sandbox object finds its machine running, it now writes the bridge it was built with over the image's when their digests differ.

## 0.28.0

### Minor Changes

- 0585f90: Add `@swirls/shuttle/quilt/worker`. `quiltPreviews({ bridge, bridgeHash })` serves the Quilt bridge on a host's preview origin and adds it to framed preview pages, so a host on Cloudflare Workers or Bun that routes its own previews gets the Browser tab's Quilt tools and agent browser questions without copying Shuttle's Worker code.

## 0.27.0

### Minor Changes

- a8c1a25: Shuttle's own agents (the conductor and its workers) can ask the browser preview for context too, with an `inspect_browser` tool: a page summary, console, network, elements with their component and source, or the person's marks. The question goes out as the same live `shuttle.browser.requested` event under the session's native run key, and `sandbox.browserAnswer` hands an answer under that key to the session's run instead of the sandbox, so the browser side is unchanged. Hosts that subclass `ShuttleRun` get the new `answerBrowserQuery` method. Screenshots are left out for now: a Looms tool result cannot carry an image.
- a8c1a25: Add Quilt tools to the Browser artifact for inspecting, commenting on and drawing over sandbox previews. Review screenshots, interactions, console output and network activity before adding them to a session draft. Hosts serving their own previews can install the bridge from `@swirls/shuttle/quilt/bridge`.

  Coding agents can ask for browser context themselves: vendor agents get an `inspect_browser` MCP tool for a page summary, console, network, elements with their component and source, a screenshot, or the person's marks. The browsers following the session answer through the new `sandbox.browserAnswer` route, and a toolbar switch turns agent access off. `answerBrowserQuery` and `browserQuerySchema` in `@swirls/shuttle/quilt` let any host answer the same questions.

## 0.26.0

### Minor Changes

- 76a4812: Vendor agents run on Archil. An agent run's bridge is now started in a process group of its own before the command that launches it returns; before, a provider that ends a command's process group when the command returns (Archil does) killed the bridge before it wrote anything, so every sign-in and turn there stopped before it started. Stopping a run signals the bridge as before and, 10 seconds later, kills whatever is still in its group, the vendor's command line included (`stopAgentRun` takes `graceSeconds`). The agents are told to keep a server running with `(set -m; nohup <command> > /tmp/<name>.log 2>&1 < /dev/null &)`, which survives the same end. A process an agent started with a plain `nohup … &` is in the bridge's group, so stopping the run kills it with the group after the grace period; only the `(set -m; nohup …)` form outlives the run. A pid or group file naming 0, -1 or 1 is never taken for the run or signalled.

  A person's own Archil sandbox makes the config directories it pins (`/root/.claude` and `/root/.codex`, owner only) each time it is found running, before its first command, so Codex can sign in there. An agent run also makes the `CLAUDE_CONFIG_DIR` and `CODEX_HOME` its environment names, in a home of its own too, when they are missing.

  A run now records its process's start time beside its pid, so a pid taken by another process after a container restart, which keeps the host's boot id, is not taken for the run. Archil and Daytona sandboxes no longer report themselves asleep for up to 10 seconds after they were woken.

  New `ShuttleHost.lockSessionDefaults`: when true, no one may change the harness and team new sessions start with. `PUT /workspace/connections/default` answers 403, the connections listing carries `defaultsLocked: true` (a new field, false otherwise), the model picked for a session (`PUT /sessions/{id}/vendor-models`) is no longer remembered as the workspace's starting model, and the composer changes only the session while `useDefaultHarness().save` saves nothing; neither shows an error. `sessionDefaultsLocked(state)` is exported for a host's own forms.

## 0.25.0

### Minor Changes

- 47b688a: Subscription sign-in is a module of the engine. A host mounts `connectionsApi()` from `@swirls/shuttle/engine` beside `shuttleApiModules` to serve `/workspace/connections`. It needs `SHUTTLE_CREDENTIALS_KEY` and an identity port that resolves a person; every connection route answers 403 to an organization's service. Where sandboxes are personal, sign-in always happens in the person's own sandbox; elsewhere in one kept for the person in that organization, `connections:<org>:<user>` (it was `connections:<user>`, so people sign in again once on such hosts).

  A host says once which vendor agents people may use, as `harnesses` on its `ShuttleHost` (such as `['claude-code', 'codex']`; `EngineEnv.HARNESSES` once resolved). An agent left out cannot be reached by any route: the connections listing leaves it out and its sign-in routes answer 404, setting it as a session's harness, the default harness, on a team or choosing its model answer 400, a headless start naming it is refused, and a turn on it runs nothing. Shuttle's own loop is always offered. `ConnectionsApiOptions` is gone.

  The React parts read `GET /capabilities`: on a backend that does not mount `connectionsApi`, `connectionsQuery` answers `NO_CONNECTIONS` (also on a 404), so the agent picker, the message box and `ConnectionsPanel` show no agents to connect and nothing waits for a sign-in. `ConnectionsPanel` no longer names Shuttle's own development setup; a host passes `setupHint` for that. `useSignIn`, `SignInProgress`, `SignInStep`, `SignInPlace`, `useServesConnections` and `NO_CONNECTIONS` are exported for hosts that build their own connect screen. The session replay no longer answers `/workspace/connections`.

  Breaking for hosts with a `credentials` port: `ownerOf` may return a promise and is asked once per vendor turn; its request has `sponsorConnected` (the agents the sponsor has connected), and its `harness` is any `HarnessId`, `shuttle` included, because where sandboxes are personal the port also decides where a session works. A session works in its sponsor's own sandbox when `ownerOf`, asked about the session's own harness, names that person, and in the sandbox it was bound to otherwise. That is decided once per sponsor and session harness, by the session's own turn or by whatever first needs the sandbox, kept until another person asks or the harness changes, and never changed while a vendor agent of the session is working. Turns of agents the conductor delegates to run where the session is; in a person's own sandbox, one the port gives to anyone else does not run. `turnCredentials` takes the owner `resolveTurnOwner` worked out. `sandboxNameForSession` and `prepareSessionSandbox` take the session's decision (`SessionOwner`) when a turn has one. `resolveHost` puts the credential port in `env` as `CREDENTIALS`. A message sent by an organization's service (`service_<name>`) is never a sponsor.

  Every `agent.turn.usage` is now followed by `shuttle.turn.billed`, the same usage with `payer` (`{ kind: 'person' | 'organization', id }` or `{ kind: 'none' }`), for metering per turn. Session event consumers must accept the new event.

  In a sandbox several people's sessions share, each vendor turn that signs in with files runs in a home directory of its own (`~/.shuttle/homes/<run>`, with `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and the XDG directories moved into it): its sign-in is placed, used, read back and stored for that person only, and the directory is removed when the turn is over: finished, stopped or unable to start. A turn whose reading of the agent failed leaves the agent and its home for the retried turn to rejoin; homes of runs that stopped and went quiet for 30 minutes are swept when the next such turn in the sandbox starts (a sandbox stopped mid-turn for longer can lose a refreshed sign-in, and the person signs in again). Vendor variables that point outside the home directory (a session's `CODEX_HOME=/elsewhere`) are not moved. Two people's turns at once no longer see or overwrite each other's sign-in files. A turn for someone with no stored sign-in stops with "not connected". The sandbox stub gains `removeAgentHome(runKey)` and `sweepAgentHomes()`, `collectAgentFiles(paths, ownHomeOf?)` reads a run's own home, and `AgentRunInput.ownHome` asks for one.

  A person's own sandbox or machine (`user:` and `local:` names) runs only that person's work. A vendor turn the port gives to anyone else, nobody included, is refused there; a folder's sandbox on Daytona is nobody's, so sign-ins are carried in and out of it per turn. While one person's agent is working in their sandbox, the session's decision is kept, another person's turns wait (told whom it is working for) without becoming the session's sponsor, and their tools, setup and publishing run in the bound sandbox. A pending vendor turn counts only while the sandbox says its run is going, asked with the new stub method `peekAgentRunState(runKey)`, which never wakes or creates the sandbox (a stopped one answers `asleep`); one whose run the sandbox does not know is forgotten, and one whose sandbox cannot be asked stops holding the session 10 minutes after its run was started or last seen running. `resolveSponsor` is now `askerOfTurn` plus `rememberAsker`. Agent runs record the boot they started in, so a reused pid after a restart is not reported running or stopped, and the home sweep never follows a link.

## 0.24.0

### Minor Changes

- a036348: Add a self-contained app preview with element selection, session permissions, worker limits and local Git checkpoints.

  Native sessions can start in Plan and switch to Build or Review between turns. The engine refuses vendor agents for read-only tasks. Vendor planning and review presets are paused until their bridges can enforce those permissions. Set roles to Conductor decides and enable Shuttle workers for these tasks.

  Deploy the engine before the client. The workbench capability enables agent policy and checkpoint controls. Checkpoints and forked branches live on the current Git machine. Download source before replacing it.

- a036348: Sessions and folders can be restored after archiving, and archiving preserves the session's saved scratch work. The shell can search sessions by title, brief, folder or repository and filter working sessions or those needing attention. The active session stays visible in a folder's preview.

  Session headers offer a worktree inspector with the actual branch, commit, uncommitted state and saved snapshot status. Closed artifact tabs can be reopened, and refused tab changes roll back with a visible error. Blocked browser storage no longer prevents the sidebar or session history from working.

  A compact agent picker opens when the agent tree cannot dock. Selecting a timeline reveals the agent through collapsed ancestors. Watched sessions suppress agent stops, interactive terminals, workspace edits and review submission. Custom artifact renderers receive the optional `readOnly` flag.

  Upgrade the engine before the React parts to serve `POST /sessions/{id}/restore` and the `workspace/restoreFolder` signal. Workspace event consumers must handle `workspace.session.restored` and `workspace.folder.restored`. Restoring an older archive cannot recover scratch work an earlier engine already deleted.

## 0.23.1

### Patch Changes

- 7194200: Speed up coding and app scaffolding sessions:

  - Increase coding agent turn limits (`worker` 60 -> 300, `reviewer` 200 -> 400, `conductor` 500 -> 1000) and lower proactive context compaction to 90k input tokens for safer 128k-context headroom.
  - Skip `shuttle-lsp` diagnostics on non-code files and directories without a project root marker, lower LSP wait timeout to 2.5s, and avoid attaching Linux `inotify` watches inside `node_modules` and framework build outputs.
  - Exclude `.output/`, `.vinxi/`, `.tanstack/`, `.nitro/`, `.vite/`, `.vercel/`, and `dist/` in `NEVER_WORK`, `stackStatus`, `sealLayer`, `changeset`, and `listFiles`, lift the 32 KiB output cap for internal git/workspace reads, and debounce `invalidateWorktree` in the UI.
  - Update conductor and worker prompts for Debian/Bun sandboxes and coarse, parallel-batched delegation.

## 0.23.0

### Minor Changes

- d206794: `normalizeWebhook` now reads GitHub's `installation_repositories` `removed` delivery as a new kind, `installation.repos.removed`, with the `fullNames` taken out of the App's access. A host that switches over `NormalizedWebhook` exhaustively has one more kind to handle. `@swirls/shuttle/git` adds `deleteCodeStorageRepo(client, repoName)`, for a host that deletes its Code Storage copy of a repository when it stops linking it. The GitHub access panel's disconnect dialog says when disconnecting deletes the work sessions saved.
- d994949: A session reads better while agents work, and there is a way to look at one with no backend.

  - **Tool cards say what was done.** A burst of tool calls reads "searched once, read 3 files, edited 2 files, ran 1 command" with how long it took, where it read "used 7 tools". While a call is under way it says what it is doing.
  - **Scrolling up holds while an agent writes.** A reader who scrolled up during a streamed reply could be pulled back to the end. Now going up always stops the following, "Jump to latest" says how many items have arrived since, and sending a message brings the conversation back to its end.
  - **The message box keeps drafts.** What is being written is kept for each session in this browser and is there on the way back. Up in an empty box brings back the last message sent. While an agent is in a turn there is a stop button beside Send; `stop={false}` on `Shuttle.Composer` leaves it out.
  - **Less is drawn for each streamed word.** The header, the message box and the artifacts pane no longer draw again with every word an agent writes. `useSession()` is unchanged. A part of your own that shows neither the turns being written nor the raw log can read `useSteadySession()` to get the same saving, and `useStreamingTurns()` gives the turns being written.
  - **`createSessionReplay`** plays a recorded session through a host's `fetch` and run store, for working on a page that shows one. `readReplay` reads a recording and `sessionReplayAnswers` answers what a session's own parts ask for. See "Looking at a session without a backend" in the hosting guide.

  `Shuttle.Composer` is a new box for each session now, so a half-written message no longer follows the reader from one session to another on a page that changes `id` in place: each session shows its own draft.

- 31ba0fc: A page that shows a session inside something of its own has less to build. Everything here is new, and a page that uses none of it is unchanged.

  - `Shuttle.SessionLayout` takes `composer` (what stands in the message box's place), `agents` and `events` (leave those panes out), `title` (`false` for a page that names the session itself) and `shortcuts` (`false` for a page whose own keys are ⌘K and ⌘J). `Shuttle.SessionHeader` takes `title`, `events` and `shortcuts` to match.
  - `Shuttle.Composer` takes `send`, which sends a message in place of the session's own route and is given a `ComposerMessage`, and `disabled`, which says outright whether the box takes a message.
  - `Shuttle.Session` takes `onActivity`, told what the session is doing once its log has been read and whenever that changes.
  - `createShuttleHost` takes `socketParams`, added to the address of a socket the browser opens by itself (a session's terminal), for a host that signs requests with a ticket and keeps no cookie.

  The empty conversation no longer names the Durable Object.

## 0.22.0

### Minor Changes

- c2b7dc4: Add a pluggable host inference port (`HostPorts.llm`) and an HTTP-backed `microsandbox` sandbox provider:

  - **`HostPorts.llm` (`HostLlmPort`)**: hosts can plug in a custom inference gateway for Shuttle's own agent loop via `resolve({ runId, orgId })` and optionally advertise provider/model metadata via `describe({ runId, orgId })`. Returning `null` falls back to Shuttle's default OpenRouter adapter and model picker.
  - **Session LLM API & Build UI**: `sessions.llmModel.get` and `sessions.llmModel.set` now include `provider: HostLlmProvider | null` when a host describes an inference provider. Shuttle's React composer renders the host provider's label, models, and `contextWindow` (and respects `allowOtherHarnesses: false`) instead of showing OpenRouter / Claude Sonnet defaults.
  - **`microsandbox` sandbox provider**: setting `SHUTTLE_WORKSPACE_MODE=microsandbox` with `MICROSANDBOX_URL` (and optional `MICROSANDBOX_TOKEN`) routes sandbox `exec`, file I/O, previews, and lifecycle calls to a local microsandbox HTTP bridge.

## 0.21.0

### Minor Changes

- abf2655: A host can give its sessions skills: folders of instructions (a `SKILL.md` and the files it points at) that every agent in the session knows of and reads when the work calls for one. Shuttle ships the mechanism and no skills, so each host gives its own.

  - `ports.skills` on a `ShuttleHost` is the new `SkillsPort`: `bundles({ runId, orgId, scope, metadata })` answers the `SkillBundle`s a session gets, most important first. It is asked when a session's sandbox is prepared, so the answer may differ by organization or session. A host that leaves it out changes nothing.
  - `defineSkillBundle`, `defineSkill` and `fixedSkills`, from `@swirls/shuttle/engine`, make a bundle from files and a port that gives every session the same bundles. `readSkillBundle`, from `@swirls/shuttle/sandbox/skills-directory`, reads a bundle from a directory in a build script.
  - Skills are copied into the session's own folder in its sandbox, `/workspace/.shuttle/<run>/skills/<bundle>/skills/<skill>`, beside its worktree: they are not part of the session's changes, and are placed again when the session moves. A skill is called `<bundle>:<skill>`, so two bundles may each have one of the same name.
  - Claude Code loads each bundle as a plugin and uses its own skill tool. Codex, Cursor and Antigravity are given the list in their standing instructions, cut to names alone past 8000 characters, the last bundles first. The sandbox image has to be rebuilt for Claude Code to load them itself: an older bridge passes over the new `plugins` field of a turn, and the agent is then pointed at the index of skills.
  - A session records which skills it was given as a `skills.placed` event. `headlessSkills(host, runId)` and `GET /sessions/{id}/skills` read them, with what the host offered that was left out and why.
  - `refreshHeadlessSkills(host, runId, acting)` and `POST /sessions/{id}/skills/refresh` ask the port anew for a running session, for a host whose skills changed after it started. Agents have what it answers from their next turn. `headlessSessions(host)` has both as `skills` and `refreshSkills`.

  See `docs/skills.md`.

## 0.20.5

### Patch Changes

- c2d8fa9: Runs on `@swirls/looms` 0.35.3. A host that pins Looms beside Shuttle moves to 0.35.3 with this release; nothing else changes for it.

  Looms 0.35.3 answers a stopped tool call where the model expects it. Before, when an agent was stopped while it waited on a tool (a conductor waiting on its worker, or a worker inside a long tool call) and a message had reached it while the tool ran, the stopped call's result was put at the end of its conversation, after that message. The model provider then refused every later turn of that agent ("tool_use ids were found without tool_result blocks immediately after"), so a session stopped with an idea steered to its agents (`stopHeadlessSession`, or the stop button) failed on the next message it was sent instead of going on.

## 0.20.4

### Patch Changes

- 109367f: Stopping a session says once which messages it stopped before answering, and stops only agents that are in a turn.

  - A message a person sent while an agent worked (an idea folded into the brief, a task waiting behind a long command) got no reply when the session was stopped: the transcript showed only "Stopped". The agent's "Stopped" line now reads "Stopped before answering “…”. It is taken up when the session goes on.", once per message, however many agents the message reached.
  - `stopHeadlessSession` (and `headlessSessions(host).stop`) stops only agents in a turn: with a model call to make, a tool call or child agent to wait on, or a message to answer. An agent at rest has no turn to stop, so a session stopped twice, or ended after a stop, no longer adds another "Stopped" line for its conductor. A thread whose state does not read as a Looms agent's is stopped as before.

## 0.20.3

### Patch Changes

- 9c20b0e: Runs on `@swirls/looms` 0.35.2. A host that pins Looms beside Shuttle moves to 0.35.2 with this release; nothing else changes for it.

  Looms 0.35.2 emits the reply a stopped turn owes once. Before, stopping a session's agent while it had a message waiting for an answer (`stopHeadlessSession`, or the stop button) made it emit its stopped reply again on every later event, so the session never came to rest and did not answer the next message it was sent. A host that replied to the waiting messages itself before stopping a turn, to avoid this, can stop the turn alone.

## 0.20.2

### Patch Changes

- 770a085: A command in an Archil sandbox is no longer cut off when its process connection goes away before it exits. From a Durable Object on Cloudflare, a connection that carried nothing for about two minutes was seen to close, so `sleep 180`, or a long install or test run that printed little, failed with "Archil process connection closed before exit" while it went on running in the sandbox. The Archil host now attaches to the command again on a new connection from the output it already took, so nothing is lost or repeated, and the command runs to its exit. A `ProcessRunner` passed to `archilHost` now also needs `attach` (`SandboxProcesses` has it), and a lost connection rejects with `ProcessConnectionLost`.
- 1058bc9: An agent message no longer offers "Open preview on port N" for a port it names only on
  127.0.0.1 or [::1], since a server bound there cannot be previewed. The agents' instructions now
  say so, and that a preview is served over https, so pages must open WebSockets with wss.

  A session shown with no workspace above it keeps its open tabs in the browser's localStorage, under
  `shuttle.tabs:<runId>`, so they come back after a reload and in another browser tab. With a
  workspace, the workspace run keeps them as before.

## 0.20.1

### Patch Changes

- d0e6c37: A session sent a message reads as working until its agents have taken the message up. Before, `headlessOutcome` (and the workspace's activity for the session) read a stopped or finished session as `completed` from the moment the message was recorded until the session read it, so a host that polls after `sendHeadlessMessage` could take the session for finished with nothing done. This is what lets a host resume a headless session a person stopped: `stopHeadlessSession` leaves the session open with its conversation, and a message sent afterwards is taken up by the conductor with everything it was told before.
- d81e470: A session whose backend serves no previews no longer offers one: an agent's message naming a port shows no "Open preview" link, and a Browser tab kept from before says "Previews are not available here" in plain words instead of "This tab can't be shown here". A Terminal tab where the backend serves no terminal says so the same way.

## 0.20.0

### Minor Changes

- e99a150: A host chooses more of the Archil machine behind a sandbox it runs on its own key. `ArchilSandboxSpec` takes `name`, the machine's name at Archil (lower case letters, digits and hyphens, at most 63 characters), which Shuttle then uses to find, stop and delete it, and `idleStopSeconds`, how long the sandbox may go unused before Shuttle's own timer stops it, keeping its disk (30 minutes when left out). A host's label is kept where it has the same key as one Shuttle adds, so a host can label its machines with its own `kind`.

  `SHUTTLE_PERSONAL_SANDBOXES=off` keeps no person's own sandbox in the deployment. On Daytona and Archil a session then stays in the sandbox it was bound to whoever gives it work, instead of moving to the sandbox of the person it works for, and the Archil provider refuses to make a person's sandbox at all. Left unset, nothing changes.

  A vendor turn that runs on an organization's API key no longer reads the sandbox's sign-in files back after it. They were read and then dropped, since only a person's refreshed sign-in is kept; now they are not read at all (`TurnCredentials.keepsSignIn`).

  The `shuttle.sandbox` label on an Archil sandbox is a value Archil accepts: a sandbox's name holds `:`, which Archil refuses in a label (it takes letters, digits, `.`, `_` and `-`, at most 63), so every sandbox create was refused. The `:` and anything else Archil refuses become `-`, and a longer name is shortened with a hash (`archilLabelValue`).

### Patch Changes

- d126d8b: Runs on `@swirls/looms` 0.35.1. A host that pins Looms beside Shuttle moves to 0.35.1 with this release; nothing else changes for it.

  Looms 0.35.1 settles a workflow node failed by its effect once, so a failure policy (skip, fallback or retry) acts on it once. Before, under load a skipped node could read as failed to the steps after it, a fallback could run twice or lose its value, and a retry could use up an attempt and ignore its result.

## 0.19.0

### Minor Changes

- 1d2b5f2: The workspace's file tree now works from the keyboard as a tree: one tab stop, Up and Down to walk the rows, Right and Left to open and close a folder or step in and out of it, Home and End for the ends, and Enter or Space to open a file. Each row was its own tab stop before. Nothing looks different.

  The control behind it is exported from the `ui` entry point for a host's own pages: `Tree` and `TreeItem`.

  Keyboard focus now stays in the workspace viewer when a file is opened from the tree, when the tree is shown again, and when "Go to file" closes. Each of these used to drop focus to the page.

- 0044841: The parts' radio groups, tab strips, filters and pickers now work from the keyboard as their roles promise: one tab stop each, arrow keys to move, Home and End to jump. They were plain buttons with a `role` before. Nothing looks different.

  The controls behind them are exported from the `ui` entry point for a host's own pages: `RadioGroup` and `RadioGroupItem`, `SegmentedControl`, `ToggleGroup` and `ToggleGroupItem`, `Tabs`, `TabsList`, `TabsTrigger` and `TabsContent`, and `DropdownMenuRadioRow`.

  - `RadioGroup` takes `activation="manual"` for a choice that is saved as it is made: the arrow keys only move, and Space or Enter picks. The sharing popover uses it, so an arrow key no longer changes who can see a session. Style the chosen `RadioGroupItem` with `aria-checked:`.
  - `TabsTrigger` takes `onClose`: Delete or Backspace on the focused tab calls it. Open files and artifact tabs close this way, and their close buttons are out of the tab order.
  - `Tabs` takes `variant="plain"` for a strip that draws itself.
  - `ToggleGroup` takes `type="single"` or `type="multiple"`, as Radix's does.

## 0.18.0

### Minor Changes

- e43dfcb: Sandboxes can run on Archil (`SHUTTLE_WORKSPACE_MODE=archil`): a Firecracker microVM per person per organization whose root disk survives a stop and a start, so a subscription sign-in made there stays there and Shuttle only checks that it exists. The host passes `ARCHIL_API_KEY`, `ARCHIL_REGION` and `ARCHIL_IMAGE` (by digest), and optionally `ARCHIL_VCPUS`, `ARCHIL_MEMORY_MIB`, `ARCHIL_API_URL`, and `ARCHIL_SANDBOXES` to give the machine (image, size, egress policy, labels, time limits) for sandboxes it runs on its own key. A person's sandbox is stopped after 30 idle minutes by Shuttle's own alarm, never paused, forked or snapshotted; its egress allows everything with no rule that could decrypt or rewrite traffic; no disk may be mounted over its home or the vendors' config directories; and it is deleted, and read back as gone, when its person disconnects their last agent. Previews reach its ports through private port tokens held by the sandbox object. The control-plane and `archil.connect.v2` process client (`@swirls/shuttle/sandbox/archil-client`, `/archil-process`) runs in a Worker or Durable Object and has no fork, pause or resume call. Install `@archildata/api-types` and `@bufbuild/protobuf` beside the package to use it.

  This is a breaking release for hosts that implement the sandbox interfaces themselves. `SandboxHost.exec` takes `onOutput`, which receives a command's output as it arrives (Archil) or once per stream when it ends (Cloudflare, Daytona, a person's machine). `SandboxProviderId` gains `archil`. `SandboxMachine` gains optional `alarm()` and `destroy()`, and `SessionSandbox` answers `destroy()` and forwards its alarm to the provider. `collectAgentFiles` refuses a personal sandbox, whose sign-ins are never read out.

- a13e2a2: Shuttle runs on `@swirls/looms` 0.35.0, which it pins exactly. A host on Shuttle moves to Looms 0.35.0 with it, and takes on its breaking changes: `WaitOutcome.cause` is required and `waitOutcome` returns null for a payload whose `output` is null; `WorkflowNodeContext` has required `attempt`, `steps`, `polling` and `poll`, and `NodeResult` a `poll` case; workflow views gain a `waiting` status and `failure`; the `nodes` projection records `skipCause`; and an agent that reaches its turn limit says "The agent stopped after N turns without finishing: its limit is maxTurns: N" instead of "Max turns exceeded (N)". Shuttle itself needed no change for these.

  The Archil process client returns flow-control credit when `onOutput` has taken a piece of output, not when it arrives, and waits for a promise `onOutput` returns before handing over the next piece, so a slow reader slows the sandbox's output instead of piling it up in memory; a process's exit is reported after the output before it. Archil's `detached` answer to a `detach()` now ends the process's output cleanly, and `wait()` then rejects with "Process is disconnected" instead of never settling; a `detached` nobody asked for fails the process as lost before its exit, as Archil's SDK reads it.

- 6d0ab0b: A repository's git store is any git host, not Code Storage by name. Breaking for hosts:

  - **`HostPorts.store`** (`StoreAccess`) replaces `HostPorts.codeStorage`, and the sandbox's `STORE` replaces `CODE_STORAGE`. For a repository and a purpose (`read`, `session`, `publish`) a store answers a smart-HTTP remote, the headers that authenticate to it, when they expire, and the refs the purpose may write; it reads a ref's head, a commit, a tree, a file and a diff without a sandbox (`reader`), and publishes a layer's commit (`publish`). `RepoRef.store.repoName` is the host's name for the repository there.
  - **`gitRemoteStore(options)`** is a store for any plain smart-HTTP git remote, such as a host's own git at its own domain with its own short-lived tokens. Session work goes under refs the host names (`refs/heads/sessions/<runId>/` by default). With `movesBranches: false` a layer published again on a new base goes to a fresh branch instead of moving one. Reads and publishes run plain git through a `GitRunner` (`sandboxGitRunner(host)` on any sandbox host), or the host's own `reader`.
  - **`codeStorageStore(tokens)`** keeps today's Code Storage behaviour on `CodeStorageTokens` (formerly `CodeStorageAccess`); `keyCodeStorageStore(env)` replaces `keyCodeStorageAccess(env)`.
  - `ChangeHost.commit` answers the branch it wrote (`ChangeCommitted.branch`); `storeChangeHost` takes a `StoreAccess`.
  - **`checkoutRepos(host, repos, { root })`** checks out working copies (URL, auth headers, branch or commit, path, shallow or full, submodules, large files) on any sandbox host. Sessions use it too.
  - Git credentials reach git only through a command's environment (`GIT_CONFIG_*` with an `http.<origin>/.extraHeader`, `gitAuthEnv`), never as a `-c` argument, so a sandbox's process list no longer shows a token.

- bfc5274: A pull request can be opened by the person who approves it. The publish card has an "Open as" choice between them and Shuttle, starting on them when their GitHub account is connected; `GET /sessions/{id}/pull-request/opener` (`api.sessions.pullRequestOpener`) says who they are on GitHub, and the approval's payload carries `openAs: 'you' | 'shuttle'`. A host lets its people open pull requests by supplying the new `githubPeople` port (`GithubPeople`, `tokenOf(userId)`); without it the App opens every pull request, as before. An approval decided by the host's policy is always opened by the App.

  Published commits are the App's again: Shuttle no longer sets the approver as a commit's author and committer, so GitHub credits and signs them as the App, and a squash merge of a pull request someone opened is theirs with the App as `Co-authored-by`. `GitEnv.AUTH_DB` is gone with it. `GitAccess.userToken()` and `GITHUB_TOKEN` are no longer tried when the App is refused opening a pull request; they remain a fallback for reading pull requests only.

  Once published, the card says the agent proposed the pull request and who opened it ("Opened as @login" or "Opened as Shuttle"), from the new optional `openedBy` login on each pull request of `shuttle.pr.published`.

  A publish that failed has a "Try again" button on its card, which asks for a new publish card with the same title and description (`api.sessions.pullRequest`). The note shown to someone with no GitHub account connected links to the host's `github` destination.

  The pull request inbox shows the author of a pull request from a Shuttle session, as it does for any other, and marks it with an icon whose tooltip names the session; its lane is "From Shuttle", since such a pull request may be opened by a person.

## 0.17.0

### Minor Changes

- c9f5a70: Shuttle runs on `@swirls/looms` 0.34.0, which it pins exactly. A host on Shuttle moves to Looms 0.34.0 with it, and takes on its breaking changes: agent sessions are renamed inboxes (`agent.session.*` events are now `agent.inbox.*`, which Shuttle's session and playbook threads read), and a WebSocket subscription carries its read grant as the socket's subprotocol rather than in its URL. Live subscriptions now ping their socket every 30 seconds and reopen one that went silent.

## 0.16.0

### Minor Changes

- 27557ff: Antigravity, Google's coding agent, joins Codex, Claude Code and Cursor as an agent people sign in to with their own subscription. A session can run on it (`harness: 'antigravity'`), or a Shuttle session's conductor can delegate to it (`delegate_antigravity`, `@antigravity`). The sandbox runs Google's unmodified `agy` CLI in headless print mode; sign-in is the CLI's own Google OAuth flow, where the person opens a link and pastes back the code it shows. Its models are the ones `agy models` lists for the account; when that list cannot be fetched, no models are guessed and the agent's own default is used.

  This is a breaking release for hosts that build a `Team` themselves: `Team` gains a required `antigravity` boolean. Team-change events recorded before it are still read.

- 96f3327: Shuttle runs on `@swirls/looms` 0.33.0, which it pins exactly. A host on Shuttle moves to Looms 0.33.0 with it, and takes on Looms's breaking changes since 0.31.1: a function tool's context has the required `toolCallId`, `effectId`, `ids` and `progress`, the `conversation` and `tokenUsage` projections changed shape, and `defaultAgentCompactor` returns a promise. Shuttle's session and playbook threads read the agent events Looms added (`agent.reply`, `agent.tool.progress`, `agent.turn.retrying`), and the session header says "Signed out" when the host refuses a session's log, instead of failing on a connection state it did not know.

## 0.15.0

### Minor Changes

- 203b229: Draw the host's `account` slot on the collapsed sidebar rail as well as in the open sidebar, so the account menu can be reached without expanding it. The new `useSidebarCollapsed()` hook tells what is in the slot which of the two it is being drawn in; a host's account element should render at an icon's width when it returns true.

### Patch Changes

- 203b229: Drop the chevron from the end of the GitHub access row in the open sidebar, so it reads like the sidebar's other links.
- 4715a60: Make the sidebar's way in to GitHub access look the same open and collapsed. The collapsed rail now shows the connected account's avatar, as the open footer does, and GitHub's mark where nothing is connected; the branch and sliders icons are gone from both.

## 0.14.1

### Patch Changes

- cadef9d: Fix publishing and session feedback for store-hosted (`origin.kind === 'store'`) repositories.

  - Include `repoLabel` and per-layer `outcome` (`opened`, `updated`, `unchanged`) on `shuttle.pr.published`, and recognize branch-only publishes and already-published branches in `preparePrPublishGate`.
  - Update `sessionFeed`, `PullPublishCard`, and `SessionHeader` to record and render published store branches instead of dropping `shuttle.pr.published` events with an empty `pulls` array.
  - Update conductor, narrator, worker, and `propose_pull_request` instructions so agents report published change branches (`review.kind === 'branch'`) accurately instead of treating empty `pulls` as a GitHub failure.

## 0.14.0

### Minor Changes

- 71fd12e: GitHub accounts are now managed in one place. `GithubAccessPanel` (with `githubAccessQuery`) lists the accounts an organization is connected to, links to each one's repository access on GitHub, connects one more from those the viewer can access, disconnects one, offers GitHub's install page to connect another, says when the GitHub App is private and can go on one account only, and shows which GitHub user the viewer acts as. The API gains `github.access`, `github.connect` and `github.disconnect`.

  There is a new destination, `{ page: 'github' }`, which a host's `ShuttleRouter` has to place. The sidebar's GitHub footer and the Link repositories dialog now lead there, and the "Add GitHub organization" links are gone.

  A GitHub account or a repository that was removed can be added again: the workspace run used to ignore the second time.

- 5504ebd: Repositories are no longer GitHub-shaped, and a session's changes can go to any repository host. This is a breaking release for hosts: what follows is what a host changes.

  - **One repository record.** A headless request's `repositories` are `RepoRef`s (`{ id, dir, label, defaultBranch, private, origin, store, hostRef }`, from `@swirls/shuttle/engine` or `/core/repo-ref`, with the zod `RepoRefZ` in `/api`). `origin` is `github`, `store` (the repository lives only in its Code Storage repository) or `demo`. Paths, branches, stacks and the outcome are keyed on `dir` and `id`. A repeated `id` or `dir` is refused, and a session whose repositories cannot be read fails when it starts instead of working in the demo repository. Records an earlier release persisted (in events, launch inputs and Durable Object storage) are still read, as GitHub `RepoRef`s, and never written again. `baseShas` starts a repository at exactly one commit.
  - **Ports for repository access.** `GitAccess.repoToken({ runId, repo, access })` replaces the installation token for every call on a repository, at `read` or `write`; `installationToken` is only for installation-level listing. New `HostPorts.codeStorage` (`CodeStorageAccess`: a token for a repository's `store` by purpose, `read`, `session` or `publish`) and `HostPorts.snapshots` (`RepoSnapshotSource`, where the memory workspace reads files from). The sandbox Durable Object gets them through its `environment()` hook as `GIT_ACCESS`, `CODE_STORAGE` and `SNAPSHOT_SOURCE`. No Code Storage repository is made implicitly: a repository whose `store` is null cannot save or move session work.
  - **Changes on any host.** Publishing goes through a `ChangeHost` per repository (`changeHostFor`, `githubChangeHost`, `storeChangeHost`). On a `store` repository each layer is a commit on its branch, made on a `publish` token for that branch, and the change is the branch. A request's `changeBranches: { prefix }` names published branches `<prefix>-<layer>`, or `<prefix>-<stack>-<layer>` after a repository's first stack.
  - **The outcome reports `changes`.** `SessionOutcome`'s `completed`, `blocked` and `failed` states carry `changes: SessionChange[]` (`{ repo, dir, branch, baseSha, headSha, review, stack, layer }`, `review` being a pull request or `{ kind: 'branch' }`) in place of `pullRequests`; `SessionPullRequest` is gone.
  - **A session environment.** A request's `environment: { scope, setup, env }` runs one setup command per repository in its worktree (reported as a `shuttle.setup.ran` event; skipped in the memory workspace) and gives every setup, command and agent run the values of the `env` names, asked of the new `HostPorts.environment` port (`EnvironmentPort.values`) when the process starts. Only names and commands are carried; values are never stored or sent in an event. `ExecOptions` gains `env`.
  - **Approvals.** `PullRequestProposal.repositories` is `{ id, label, origin }[]` instead of `owner/name` strings.
  - **Events an older host cannot read.** `workspace.repo.linked`, `workspace.session.requested` and the session launch input carry `RepoRef`s (and the request's `environment` and `changeBranches`); `workspace.repo.unlinked` names `repoId`; `shuttle.pr.published` layers carry `review` and `baseSha` in place of `pull`; `shuttle.setup.ran` is new.

### Patch Changes

- 0785093: The collapsed sidebar has a GitHub icon at the bottom that leads to `{ page: 'github' }`. Its tooltip and screen-reader label read "GitHub access", or "Connect GitHub" when no account is connected. The expanded sidebar's GitHub link now has the same screen-reader label, without the account names, and its "Connect GitHub" button is highlighted while the GitHub page is open.

## 0.13.3

### Patch Changes

- eb4d5a7: Depends on `@swirls/looms` 0.31.1, whose debugger draws no platform scrollbars.

## 0.13.2

### Patch Changes

- b4dde8e: Record only the pull requests that changed during an inbox sync, and keep at most the newest 100 closed pull records, so a pulls object no longer grows with every pull it ever saw.
- a6b1872: The repositories button under a session's composer lists the repositories the session started with, where it used to list its folder's as they are now. A session keeps the ones it started with, so the two differ once a repository is linked to or unlinked from the folder.

  - `SessionFeed` gains `repos`, read from the session's start.
  - The popover no longer has "Manage repos". The folder's name in its header links to the folder, where repositories are linked.
  - It shows for a session whose host keeps no folders, too.
  - Linking reads "Link repositories" everywhere, and the dialog says that only new sessions get what is linked.

## 0.13.1

### Patch Changes

- 80856b4: Run on `@swirls/looms` 0.31.0. Pin Looms to `0.31.0` together with this Shuttle release; Shuttle pins Looms exactly.

  Looms 0.31.0 changes the swarm module (a failed member activation no longer fails the swarm run; `SwarmMemberStatus` gains `failed` and `lastError`) and adds an opt-in `handlesEffectFailures` flag for threads. Shuttle runs no swarm and defines no thread that uses the flag, so nothing else changes here.

## 0.13.0

### Minor Changes

- 6d62d4a: Run on `@swirls/looms` 0.30.0. Shuttle pins Looms exactly, so a host that embeds Shuttle pins `@swirls/looms` to `0.30.0` with this release.

## 0.12.0

### Minor Changes

- 08cc6eb: Run on `@swirls/looms` 0.28.0. Shuttle now requires Looms 0.28.0 exactly, so a host that embeds Shuttle must move its own `@swirls/looms` to 0.28.0 in the same change.

  The model adapter hands the run a model call is made for to Looms when it reads attached files, as Looms 0.27.0 requires. Attachments are still read from the session's asset store.

  Since Looms 0.27.1, projectors on a Durable Object, including any a host adds through `projectors`, are delivered from the object's alarm instead of under the request that appended the events. A host whose `ShuttleRun` subclass overrides `alarm()` must call `super.alarm()`.

## 0.11.0

### Minor Changes

- 638dc62: A host can decide an approval by policy when its gate opens. The `approvals` port takes an optional `decide`, asked once for a pull request proposal (`publish-pull-request`) or a review an agent asks to submit (`submit-review`) with the session's organization, owner, `hostMetadata` and the proposal. `approve` and `reject` settle the gate at once, recorded as decided by `host-policy` (`POLICY_DECIDER`), and the session is never blocked on it; `undecided`, no `decide`, or a `decide` that throws leaves the gate waiting for an answer, as before.

  The headless API gains `sendHeadlessMessage` and `stopHeadlessSession`, also on `headlessSessions(host)` as `message` and `stop`: a message to a session as a person would type it, and a stop of the turns its agents are in. Both refuse an `acting` that could not open the session.

  `ApprovalKind` now includes `submit-review`.

## 0.10.0

### Minor Changes

- 241c9a9: A host can say how a run's ids are written. `ShuttleHost` takes `ids`, Looms's `LoomsIds`, and gives it to every run's object and to the routes that reach one, so a session's threads, events and waits come out in the host's own format. Left out, they are Looms's TypeIDs, as before.

## 0.9.0

### Minor Changes

- 15644a1: Run on `@swirls/looms` 0.26.0, where ids are TypeIDs by default and a host can supply its own id format.

  The engine names a session's child threads (the conductor, narrators, reviewers and intake) through the format the run was started with, `ctx.ids`, instead of Looms's default. A host that passes `ids` to Looms now gets every Shuttle thread in its own format.

  Breaking: Looms 0.26.0 gives every derived child thread a new name, so a session in flight across the upgrade will not replay. Let running sessions finish, or stop them, before upgrading.

## 0.8.0

### Minor Changes

- e4cb471: Right-clicking a folder or a session in the sidebar opens the same menu as its "…" button: Rename and Archive for a session, and Rename, Link repository… and Archive for a folder.

### Patch Changes

- d8fecb8: A browser tab opened on a port no longer loads `http://<port>` (or the viewer's own `localhost`) while the session's preview address is still loading; it waits for the sandbox's preview, and says so when the sandbox serves none.

## 0.7.1

### Patch Changes

- 864aecb: Depends on `@swirls/looms` 0.24.0, whose NATS projector can leave ephemeral events out of a stream. Nothing in Shuttle's own behaviour changes. A host has to be on the same Looms version as Shuttle, so move both together.

## 0.7.0

### Minor Changes

- ba65e8f: A host can copy each run's events somewhere of its own: `ShuttleHost` takes `projectors`, a function from a run's id to Looms projectors, which run after Shuttle's own. It is asked once for each run, when the run's object is configured. A host that supplies none gets what it got before.

## 0.6.0

### Minor Changes

- 41c7bc9: `serveShuttle` takes `basePath`, such as `'/shuttle'`, for a host whose own routes sit beside Shuttle's: it answers only paths under it, takes it off before a module sees the path (`/capabilities` and read grants included), and answers a path under it that no module claims with a 404 a listed origin can read. `sessionTenant({ user, orgId, role?, runNames? })` in `@swirls/shuttle/api` builds the `Tenant` for `<Shuttle.Provider>` with `pulls: null`, for a host that serves sessions without `GET /me`. How run ids are made and read (`scopedRunId`, `personalRunId`, `parseRunId` and the rest) moves from `@swirls/shuttle/engine/tenancy/run-id` to `@swirls/shuttle/api`, beside `tenantRunIds` and `DEFAULT_RUN_NAMES`; the engine's `runNames(env)` is in `@swirls/shuttle/engine/tenancy/run-names`.

### Patch Changes

- f04cdde: Depends on `@swirls/looms` 0.23.0, whose NATS projector can reach a stream through a transport the host supplies and can put a run's attributes in its subjects. Nothing in Shuttle's own behaviour changes. A host has to be on the same Looms version as Shuttle, so move both together.
- 8b82997: Back off the wait page for a preview port and stop its poll while the tab is hidden, so a preview whose port never comes up no longer spends the Worker's request budget or its error signal.

## 0.5.1

### Patch Changes

- 61c0e58: Depends on `@swirls/looms` 0.22.1, which fixes a Durable Object that was rebuilt before its alarm fired dropping the wake that alarm was holding. A host has to be on the same Looms version as Shuttle, so move both together.

## 0.5.0

### Minor Changes

- b73e904: What only the engine needs is no longer installed with the package: `ai`, `@cloudflare/sandbox` and `@daytona/sdk` are optional peer dependencies, which a host that runs `@swirls/shuttle/engine` installs beside it. A page that uses the React parts does not carry them.
- b73e904: The engine serves Shuttle's HTTP API in modules a host mounts: `serveShuttle(host, { modules })` from `@swirls/shuttle/engine`, with `sessionApi`, `assetsApi`, `terminalApi` and `firehoseApi` there and `runsApi` and `shuttleApiModules` in `@swirls/shuttle/engine/worker`. It asks the host's identity port who a request acts for, checks who may open the run a path names, answers pages on other origins (`origins`), and gives read grants for a run's log (`grantSecret`). Two new ports, `people` and `previews`, replace what those routes read from Shuttle's own database. See `docs/hosting.md`.
- b73e904: The React parts work against a host that mounts only some of the backend. `createShuttleHost` takes `headers`, added to every request that can carry one, and asks for the backend's cookie when it is on another origin. The parts read `GET /capabilities` and leave out artifact types whose `needs` the backend does not serve. `<Shuttle.Session readOnly>` shows a session without the means to change it. `Tenant.runs.pulls` may be `null` for a host with no pull request inbox. The parts read a run's log with the same credentials, and across origins open its live socket with a read grant they ask the backend for. `@swirls/looms` moves to 0.22.0; a host installs the same version.

## 0.4.0

### Minor Changes

- 61c3527: The engine a host runs Shuttle's sessions on is now in the package: `@swirls/shuttle/engine` (host ports and headless sessions), `@swirls/shuttle/engine/worker` (the Durable Objects a host's Worker binds), and the modules under `@swirls/shuttle/engine/*`, `@swirls/shuttle/git/*` and `@swirls/shuttle/sandbox/*`. See `docs/hosting.md`.

## 0.3.0

### Minor Changes

- 4485f41: Typing `@` in the message box opens a menu of what the message can point at: team members to hand it to, the workspace's other sessions, and the files in the session's repositories. Files are read once from the new `sandbox.paths` route (`GET /sessions/{id}/sandbox/paths`) and searched in the browser as you type. `sessions.say` takes `references`, and the session records them on `shuttle.user.said`: a file by its worktree path, a session with a short digest the Worker reads when the message is sent. Agents get both listed under the message. Mentions are highlighted in the message box as they are picked, and in the conversation, where a file opens in the artifacts pane and a session links to it. `OpenArtifact` accepts `'file'` with a worktree path. A session reference can carry a `label`, the text it is written as: two sessions with the same title are written `@title` and `@title (2)`, so each mention links to its own session. Sessions in the menu show their folder and how recently they changed. A message's mentions survive copy and paste: each message has a Copy button, copying from the message box keeps the mentions in the selection, and pasting either into the message box brings the mentions back as picks. `sandbox.paths` takes and returns an `etag`, so a list that has not changed is not sent again; the menu reads it again only when the session's event log shows something that may have made, deleted or moved files, and adds files agents write in place. Sessions in the menu are ordered by how well they match.
- 9f2ce8b: `@swirls/looms` moves to 0.20.0 and `effect` to 4.1.4; a host installs the same versions. The workspace run's `session.requested` event can carry `hostMetadata`, a string map a host attaches to a session it starts, which the parts keep and do not read.
- 8ac48b8: Start a session with files. `createSession` takes optional `files`, sent as multipart form data,
  and the workspace's `session.requested` event carries them as `attachments`. `StartAttachments`
  and `useStartAttachments` add pasted screenshots to a composer, keeping any text that was copied
  with them.
- e112375: Markdown in the conversation, pull requests and reviews is rendered with `@pierre/words` instead of `react-markdown`. While a reply streams, unfinished bold, code and links show as they will end up, new text fades in, and the caret follows the text into lists and code blocks. Code blocks are highlighted with `@pierre/highlights` in the diff viewer's theme and have a Copy button. `theme.css` styles the markdown through its `data-markdown` elements, and the `.caret` class is gone. `@pierre/diffs` moves to 1.7.0-beta.4, the release that shares `@pierre/highlights` 0.5.1.

### Patch Changes

- f7c8678: A pull request a session publishes no longer says its checks are running before anything has been heard about them, which never cleared in a repository with no checks. The Workspace tab no longer says "Not pushed" for a branch that is: a published branch is compared with GitHub by the tree it holds rather than by its commit, which GitHub makes under another name. The sandbox API's `workspace` reports each commit's `tree` and what the session last `published` of each branch.
- b27f5d4: Tightens the parts' types as part of a stricter lint. `useWidthBucket` no longer takes a type argument. `ShuttleHost.signalRun` takes its input as a JSON object. `ShuttleRouter.navigate` and the identity's `listPeople` and `connectGithub` are function properties, so they can be passed on without binding. Data read from storage and from the sandbox is checked before it is used.

## 0.2.0

### Minor Changes

- 90e4169: The Workspace tab can compare each repository's changes with something other than where the session started: only uncommitted work, one of the session's pull requests, everything since a commit, or any branch. The pull requests a session opened are shown at the top of the tab with their checks, review and whether everything is pushed, and the session's commits are drawn as a line with each pull request over its own. The sandbox API takes an `against` comparison on `workspace`, `file` and `diff`, reports each repository's head, commits and how its changes were measured, and lists branches with `branches`.

### Patch Changes

- 6ed464e: Depends on `@swirls/looms` 0.18.1, whose wakes no longer stop for good after 100 steps. Long
  sessions stalled there until someone sent a message. Looms 0.18 expects
  `@cloudflare/workers-types` 5 when it is installed.
- 6ed464e: The publish card says when it will push to a pull request the layer already has: it is titled
  "Update owner/repo#13", links to that pull request, and offers "Push update" instead of
  "Publish as draft" and "Publish", which did nothing different for an existing pull request.
  After publishing it says "Updated #13" rather than "Opened 1 pull request". `PublishedPull`
  gains an optional `outcome` (`opened`, `updated` or `unchanged`).

## 0.1.1

### Patch Changes

- 1c169a0: A tab whose artifact type is not registered now says so instead of showing an empty pane. This
  happens when a session's tab was opened by a host that has a type of its own and is then viewed
  in one that does not.

## 0.1.0

### Minor Changes

- b6ff58e: First release. Shuttle's UI as React parts (`@swirls/shuttle/react`): a provider, a session and
  its panes, artifact types a host can add to, the plain controls and the theme. With them, the
  backend's API contract (`@swirls/shuttle/api`) and the workspace and pulls runs' events
  (`@swirls/shuttle/core/workspace`, `@swirls/shuttle/core/pulls`).
