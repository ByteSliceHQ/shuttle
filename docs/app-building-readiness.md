# Application building readiness

Assessment from the repository on December 12, 2026. This extends the
[worktree and thread review](./dx-review.md) to the journey from an idea to an application.
The assessment distinguishes Shuttle's standalone experience from its integration in Swirls Build.

## What Swirls Build already provides

The Swirls v2 `fix/build-review` branch hosts the shared session in `apps/web`. Its own
sidebar and command menu navigate business threads. Swirls Control fixes the repository
scope when work starts and can create hosted source for a first session. The engine resolves
credentials, runs the session, serves port previews and handles stopping and resuming machines.
Swirls tracks the change through review, checks, decisions and shipping. A developer can
already work with a hosted repository or GitHub in this flow.

A Swirls thread can outlive a Shuttle session. **Continue** resumes the session where possible.
**Start over** can create another run with a fresh checkout in the same thread. Tickets, open
files, activity and drafts need to follow the run. In contrast, an agent thread inside a
Shuttle session shares that session's files. Archiving in Shuttle's own sidebar has no bearing
on Swirls machine retention or publishing.

For Swirls, start with the existing Build screen and take one supported app from the first
prompt to a healthy preview, a verified revision and a working deployed URL. Put process
supervision, worktree visibility, checkpoint recovery and execution controls in reusable
Shuttle parts. Leave business policy, source hosting, deployment decisions and the choice of
navigation to the host. A desktop app can mount the same Build experience and opt into native
file or local runner access without making those prerequisites for the browser.

## Standalone assessment

Shuttle already supports agents and team presets, model selection,
steering, file editing with conflict detection, diagnostics, terminals, sandbox previews, saved
work, review and PR publishing. A developer who understands those pieces can assemble a workflow.
The product still needs to make that workflow dependable for someone starting with an app idea.

The home screen offers a blank coding task and a web app starter. A folder with no linked
repositories starts in a demo workspace. An app starter asks for a single self-contained
`app/index.html`. The App preview displays that file in an isolated frame. It supports fit,
tablet and phone widths, a source link, HTML download and refresh. Inspect an element or
select a reported error to add context to a draft. Sending still takes a separate action.
The frame checks for horizontal scrolling and likely missing labels on visible controls
when it loads, resizes, navigates by hash or handles a click. Findings can be dismissed
or added to an unsent draft. The parent only accepts bounded counts, width and an overflow
flag from the mounted frame for these checks. Confirm the findings before editing. A full accessibility audit requires additional testing.
An existing session can open App preview from the artifact menu. The Browser tab continues
to serve projects with their own dev servers.

The goal is for a person to describe an application, get a working preview,
change it visually or through code, understand and steer the agents, recover an earlier version,
and publish it without assembling the development environment themselves.

## Current recovery behavior

Open **Worktree → Checkpoints** on a running Git machine with idle agents. Each repository
has its own list, scoped to that session. A local Git ref holds a snapshot of on-disk files,
including untracked files, excluding ignored untracked files and setup caches. Save editor
buffers first. The list shows the latest 80 entries. Restore saves a recovery point, applies
the file differences and leaves HEAD and the staging area alone. A conflicting ignored file
can prevent a restore. Reload to find the recovery point. Fork creates a local branch
without switching the active checkout. The fork shares the same machine lifetime.

Download a ZIP before replacing the machine. The 8 MiB export uses Git archive rules, including
`export-ignore`. It contains source files and can include sensitive unignored files. It excludes
history, chat, setup state and submodule contents. Restoring code leaves external side effects,
such as database changes, in place.

## Standalone priorities

| Priority | Capability                           | What should happen                                                                                                                                                                                                                                       |
| -------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | New app and import flows             | Offer “Create an app” and “Work on an existing repository.” New apps get a real project, a supported starter, durable source storage and a small setup checklist. Explain missing provider access before starting work.                                  |
| 1        | A managed development runtime        | Detect or configure install, dev, build and test commands. Supervise named processes, assign ports, check readiness and open the preview automatically. Show startup failure and offer retry/restart without requiring terminal archaeology.             |
| 1        | Explicit agent control               | Let people choose Plan, Build and Review, set execution limits, approve scope and direct work to an agent. Make enforced policy visible separately from an instruction the model is expected to follow.                                                  |
| 2        | A visual feedback loop               | Support responsive preview sizes, screenshots, element selection and annotations. Carry the selected route, element, image and relevant browser errors into the next agent request. Give agents a supported way to inspect and exercise the running app. |
| 2        | Environment and application services | Expose setup status, missing secret names and service connections in the product. Start with one supported database/auth setup. Keep secret values out of prompts, events and repository config, using the existing environment resolution mechanism.    |
| 2        | Checkpoints and experiments          | Before a meaningful change, preserve a named code revision. Offer restore and fork for experiments. Explain the limits of restoring code. External databases and actions have their own history.                                                         |
| 2        | Verification tied to a revision      | Record build, types, tests and browser smoke results for the exact code being shown. Show failures as tasks people can inspect and retry. An agent's completion message should not substitute for a recorded check result.                               |
| 3        | Publishing an application            | Connect a deployment target, show required configuration, create a preview deployment and promote a chosen revision. Keep app URL, deployment logs, health and rollback available beside the source and conversation.                                    |

These priorities concern application building. The switcher, worktree inventory and attention
inbox in the earlier review remain valuable for managing many sessions.

## Make control explicit

Existing agent selection, team presets, model/effort settings, routing and stop controls are worth
keeping. The missing layer is a small, understandable policy that survives delegation and applies
consistently to every agent adapter.

- **Mode.** Plan and Review enforce their stated write restrictions. Build permits the changes
  approved for that session. A planning conversation can explicitly transition into execution.
- **Autonomy.** Say which actions proceed automatically and which require a decision. Apply the
  policy at tool/process execution and external action boundaries, including delegated agents.
- **Limits.** Let the person cap elapsed execution, tool steps and parallel workers. Report usage
  and cost where the provider exposes it. Mark missing usage as unavailable.
- **Scope.** Show repositories, worktrees, selected task, agent and allowed services. A new
  instruction that expands scope should update a durable session decision.
- **Interruption.** Offer stop for a task or the whole session, explain what is still running,
  and give queued instructions an explicit disposition when work resumes.
- **Tasks.** Show the plan, dependencies, current owner and verification state in editable form.
  People should be able to reassign or narrow a task without rewriting the whole conversation.

**Plan first** pins a native agent and policy before the first turn. A headless host can
pass `harness: 'shuttle'` and `initialPolicy: { mode: 'plan', workerTurns: 5 }`.
Use Agent permissions between turns to change the mode. [Policy checks](../packages/engine/src/session/agent-policy.ts)
restrict native Plan and Review to inspecting files and changes and asking questions.
A worker can have fewer permissions than its parent. Worker limits apply per native task.
Human edits, host setup and running processes remain outside this policy.

The vendor bridges currently run their own tools. The engine refuses protected tasks before
entering a vendor bridge. The corresponding vendor roles in older team presets are paused.
Choose Conductor decides for vendor coding and enable native workers for restricted tasks.
A session that changes to a vendor while protected must return to Shuttle or explicitly enter
Build. A dedicated pull request review still requires human approval to post comments.

## Remaining delivery milestone

Deliver one supported app workflow all the way through. Choose a starter whose development,
persistence and deployment paths can be tested reliably. Keep arbitrary repository import as
the advanced path while this workflow becomes dependable.

1. A new person chooses Web app and describes a small application.
2. Shuttle provisions source and starts the app. Projects with dependencies need managed setup.
3. A healthy preview opens automatically. Process status and failures are visible.
4. The person asks for a change by selecting part of the preview. An agent makes it and verifies it.
5. The person edits a file directly and the preview updates without losing the agent context.
6. They restore an earlier checkpoint, then resume work from it.
7. They publish a preview deployment and receive its URL.
8. They close Shuttle and later reopen the same project, with the appropriate revision,
   configuration and working context restored.

Run this as an observed product test with people unfamiliar with the implementation. Success
means no assistance from a maintainer, no manual port discovery and no terminal commands required
for the supported starter. Record failures and time spent at each step before broadening stack
support. Include a cold sandbox, failed install, crashed dev server and interrupted agent run in
the regression scenarios.

## Implementation direction

Build on existing engine contracts. A versioned project configuration can describe setup,
named processes, checks and deployment commands. Reuse it for agents, the UI and recovery rather
than asking each to infer those commands independently. Put secret references in configuration. The host resolves the values.

Keep process supervision, execution policy, verification records and deployment lifecycle as
cohesive modules with explicit contracts. Their state should be durable enough to explain what
survived a restart. Keep the UI's simple path focused on the running application. Expose the
terminal, file editor, event history and agent controls directly when a person needs them.

## Code references

- [Home](../apps/web/src/routes/_app/index.tsx) and
  [folder start flow](../apps/web/src/routes/_app/folders.$folderId.tsx).
- [Preview viewer](../packages/react/src/features/artifacts/browser-viewer.tsx) and
  [file editor](../packages/react/src/features/artifacts/file-pane.tsx).
- [Session environment](../packages/sandbox/src/environment.ts) and
  [session preparation](../packages/engine/src/session/handoff.ts).
- [Team controls](../packages/react/src/features/sessions/harness-switcher.tsx),
  [task framing](../packages/engine/src/team.ts) and
  [conductor behavior](../packages/engine/src/agents/conductor.ts).
