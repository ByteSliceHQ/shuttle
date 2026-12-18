# Sessions: worktrees, checkpoints and agent permissions

A session is a conversation and the repository worktrees it works in. This page says what a
person can do with one, in Shuttle's own app and in a host built from the parts, and where the
limits are. How a host serves and shows a session is in [hosting.md](./hosting.md). Where one
runs, and how it moves, is in [sandboxes.md](./sandboxes.md).

## Terms

- A **folder** groups sessions and supplies repository defaults.
- A **session** keeps a conversation and its repository worktrees.
- An **agent thread** runs inside a session. The agent threads of one session share its
  worktrees.
- A **sandbox** is where execution happens. Several sessions can share a folder's sandbox while
  keeping different checkouts.

A branch, an agent thread and a machine are related, but none of them identifies the other two.

## Archiving and restoring

Archiving a session (`POST /sessions/{id}/archive`) changes the listing and nothing else. The
session's history stays, and so does the scratch repository that saves the work of a session
with no linked repository. `POST /sessions/{id}/restore` puts the session back in the listing,
and the `workspace/restoreFolder` signal does the same for a folder. They are recorded as
`workspace.session.restored` and `workspace.folder.restored`.

- Restoring a folder does not restore a session that was archived on its own.
- Engines before 0.24.0 deleted a session's scratch repository when it was archived. Restoring
  such a session brings back its listing and history, and its files are gone.
- Archiving is about Shuttle's listing. What a host keeps or publishes for the same work is the
  host's to decide.

## Finding a session

The sidebar shows the first five sessions of each folder, and always the one that is open, in
its place in the order. Search reads every listed session: its title, its brief, its folder's
name and its repositories. **Working** and **Needs attention** narrow the list by what a session
is doing. Opening a session reveals its folder when the folder was collapsed.

The sidebar's preferences, the recent sessions and the unread marks are kept in the browser's
storage. When the browser refuses that storage the sidebar still works and forgets them.

## The worktree inspector

**Worktree** in a session's header shows the checkout as it is: each repository's branch and
commit, its changed files and whether anything is uncommitted, its path, and whether the work is
saved or the sandbox asleep. It reads when it is opened and when it is refreshed.

- A saved summary of a sleeping session may not say what branch it was on or whether it was
  dirty. The inspector then says the state is unknown. It never reports a clean tree it has not
  seen.
- Paths are the sandbox's. On a person's own machine the same files may be at another path.

## Checkpoints

A checkpoint is a snapshot of one repository's files in a session, kept as a local Git ref.
**Worktree → Checkpoints** lists them, and the API is one route:
`POST /sessions/{id}/sandbox/checkpoints` with `{ repo, action }`.

| `action.kind` | Takes  | Does                                                                           |
| ------------- | ------ | ------------------------------------------------------------------------------ |
| `list`        |        | Lists the repository's checkpoints in this session, newest first.              |
| `create`      | `name` | Saves the files on disk under a name of up to 80 characters.                   |
| `restore`     | `id`   | Saves a recovery checkpoint, then makes the files match the chosen checkpoint. |
| `fork`        | `id`   | Makes the local branch `shuttle-fork/<id>` at the checkpoint.                  |
| `download`    | `id`   | Answers with a ZIP of the checkpoint's source in `zip`.                        |

Every answer carries the list, cut to the newest 80.

- **When.** The sandbox has to be awake and a Git machine, and the session's agents idle. The
  memory workspace has no checkpoints. Asked at any other time the route answers 409 and says
  why.
- **What is saved.** The files on disk, untracked ones included. Ignored files and setup caches
  are left out. What is open and unsaved in an editor is not on disk, so save it first. A
  repository with unresolved merge conflicts is refused.
- **What is left alone.** Saving and restoring do not move `HEAD` or touch the staging area.
- **Restoring.** The recovery checkpoint is named "Before restoring" and the id it replaced, so
  a restore can itself be undone. An ignored file in the way of a file the checkpoint has stops
  the restore, and the recovery checkpoint is kept either way. Reload the list to find it.
- **Forking.** The branch is made without switching the checkout, so the session carries on
  where it was.
- **Where they live.** Under `refs/shuttle/checkpoints/` in the checkout on the machine, one
  list per session and repository. They are not part of the work a session saves to the git
  store, so a checkpoint and a fork last as long as that machine does. Download the source
  before replacing it.
- **Downloading.** The ZIP is made with `git archive`, so it follows `export-ignore`, and it is
  refused above 8 MiB. It holds source files, which can include a sensitive file that is not
  ignored. It leaves out history, the conversation, setup state and the contents of submodules.
- **What a restore cannot undo.** Anything outside the files: rows written to a database, a
  message sent, a deployment made.

## Agent permissions

A session has a policy for its agents: `{ mode, workerTurns }`, read and set at
`GET` and `PUT /sessions/{id}/agent-policy`. A session starts in `build` with no worker limit.

| Mode     | Agents may                                         |
| -------- | -------------------------------------------------- |
| `build`  | Edit files, run commands and delegate tasks.       |
| `plan`   | Read files and propose steps. They change nothing. |
| `review` | Read files and changes and report what they find.  |

- **Changing it.** **Agent permissions** in the session's header changes the policy between
  turns: it is closed while an agent is working or waiting on an answer. Starting with **Plan
  first** sets the policy before the first turn.
- **Delegation.** A task one agent hands another can narrow the session's permissions and never
  widen them. A worker in a `plan` session plans.
- **Worker limits.** `workerTurns` (1 to 60, or `null` for the engine's own limit) caps the
  model turns of each task given to a Shuttle worker. A worker that reaches it stops and says
  so.
- **Shuttle's own agents only.** A vendor agent (Claude Code, Codex and the others) runs its own
  tools, where the engine cannot hold it to reading. The engine therefore refuses to start one
  for a `plan` or `review` task, or as a reviewer or an aside, before its bridge opens. The vendor planning
  and review roles in team presets are paused for the same reason. To use a vendor for coding
  in a restricted session, choose **Conductor decides** and turn on Shuttle workers for the
  restricted tasks.
- **What the policy does not cover.** A person's own edits, the host's setup commands and
  processes already running. A pull request review an agent drafts still waits for a person
  before it is posted, in every mode.
- **Which backends have it.** The parts show the permission and checkpoint controls when
  `GET /capabilities` says `workbench`, which a backend does once it mounts the session API.
  Upgrade the engine before the parts.

A headless session takes the same policy when it starts. See "Headless sessions" in
[hosting.md](./hosting.md).

## Browser

The **Browser** tab shows a page and lets a person point at it. The address bar takes:

- **A port** (`3000`, `localhost:3000/cart`): a server running in the session's sandbox, on the
  backend's preview hosts. See "Previews" in [hosting.md](./hosting.md).
- **An address** (`https://example.com`).
- **An HTML file in the workspace** (`site/index.html`, or `file:` before any path). It needs no
  server and no preview hosting: it is shown in a sandboxed frame with an opaque origin, which may
  run its own scripts but load nothing that is not inline. It is shown again when it changes.
  Where a backend has no previews, this is what the tab shows, and with nothing open it lists the
  workspace's HTML files.

Quilt runs inside the page either way:

- **Pointing at something.** Inspect an element, comment on one or draw on the page, then review
  the marks with the page's console, network and clicks and add them to the message being
  written, with a screenshot. Nothing is sent until the person sends it.
- **Screen sizes.** Fit, tablet (768px) and phone (390px).
- **Checks.** When the page connects and whenever its width changes, it reports console errors,
  failed requests, sideways scrolling and visible controls with no label. A finding can be
  dismissed or added to the message. They are prompts to look, not an accessibility audit.
- **Agents.** Agents ask the page for the same context with `inspect_browser`, and the checks
  are in its summary. See [packages/quilt/README.md](../packages/quilt/README.md).
