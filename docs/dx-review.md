# Shuttle worktree and thread DX review

Reviewed December 12, 2026. The review covered the shared React parts, workspace events and projections,
session management API, sandbox checkout and handoff, artifact persistence, and desktop runner
boundary. This is a source and local replay review. It does not measure a production deployment.

## Product assessment

Shuttle provides durable sessions, replayable agent activity, work isolated by
session, movable sandboxes, and UI parts a host can compose. The main DX gap is keeping the
developer oriented across those boundaries. The interface should answer four questions without
making someone reconstruct event history.

1. What needs me now?
2. Which checkout will this action affect?
3. What work is saved, and where can it resume?
4. How do I return to the place I was working?

Use consistent terms. A **folder** groups sessions and supplies repository defaults. A **session**
keeps a conversation and its repository worktrees. An **agent thread** runs inside that session. Agent threads in one session share its worktrees. A **sandbox** is where execution happens. Several
sessions can share a folder's sandbox while keeping different checkouts. A branch, thread and
machine are related, but none uniquely identifies the other two.

## Findings addressed

| Priority | Finding                                                                                                                                                       | Change and evidence                                                                                                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| High     | Archiving deleted the scratch repository used to save and move sessions with no linked repository. Archived history could outlive the files it referred to.   | Archive now only changes the listing. The API test verifies that no scratch store is deleted and that archive/restore reaches both people's private listings.                                                                            |
| High     | Closing and reopening a singleton artifact reused an idempotency key the engine remembered forever. The UI could appear to reopen a tab that never persisted. | Removed lifetime deduplication of open actions. Opening an already open tab remains idempotent in the reducer. The engine test closes and reopens Workspace with the same id.                                                            |
| Medium   | Closing the final tab never cleared optimistic operations once the projection became empty.                                                                   | An empty projected set now acknowledges the close. An absent projection still retains pending work. Regression tests cover both.                                                                                                         |
| Medium   | A refused tab save remained overlaid on server state, leaving a false impression that it succeeded.                                                           | Failed operations are removed individually and the artifact pane reports the failure. Browser fault injection verified that a refused close restores Workspace and a refused open leaves no Notes tab.                                   |
| Medium   | Archive was a dead end in both folder and session menus.                                                                                                      | Added restore events, engine signals, session API, projections and menus. Restoring a folder does not restore separately archived sessions. Tests exercise replay and runtime signals.                                                   |
| Medium   | The sidebar hid older sessions behind five-row previews and offered no search or activity filter.                                                             | Search covers all listed sessions, brief text, folder names and repository labels. Working and Needs attention filters use the existing activity model. Search results expand fully. Tests cover hidden results and archive preferences. |
| Medium   | The current session could sit below the preview or inside a closed folder after navigation.                                                                   | Navigation reveals its folder, and the preview includes the active session without changing chronological order or duplicating it. Users can still collapse the folder afterward.                                                        |
| Medium   | Session repository metadata named the default branch, without making the actual checkout, dirt or saved state readily available.                              | Added an on-demand worktree inspector to the session header. It shows actual branch and commit, changed files, uncommitted state, path, saved/asleep state, refresh and artifact shortcuts. Unknown branch state stays unknown.          |
| Low      | Sidebar rename/archive/create failures had no visible feedback. Storage exceptions could break navigation.                                                    | Mutation failures now appear beside the affected folder. Sidebar preferences, recent-session writes and unread-state reads tolerate unavailable browser storage.                                                                         |

## Shared controls in embedded sessions

At widths under 980 CSS pixels the docked agent tree becomes an Agents button. Selecting a
timeline closes the picker, reveals the conversation and opens collapsed ancestors in the tree.
A replay in the Swirls Build host at 520 pixels exercised switching to the conductor, inspecting
a dirty checkout and going directly from its worktree to Workspace.

Watch mode removes interactive terminals, agent stop, file modification and review controls
from the shared parts. Custom artifacts receive the read-only flag. Hosts still need to enforce
access on every engine request. A signed ticket that has already been issued has its own expiry.

## Code references

- [`sessions.ts`](../packages/engine/src/api/sessions.ts),
  [`signals.ts`](../packages/engine/src/workspace/signals.ts) and
  [`workspace.ts`](../packages/core/src/workspace.ts) for lifecycle semantics.
- [`session-list.ts`](../packages/react/src/features/workspace/session-list.ts) and
  [`folder-group.tsx`](../packages/react/src/features/workspace/folder-group.tsx) for navigation.
- [`session-worktree.tsx`](../packages/react/src/features/sessions/session-worktree.tsx) for checkout visibility.
- [`use-session-tabs.ts`](../packages/react/src/features/sessions/use-session-tabs.ts) and
  [`session-tabs.ts`](../packages/react/src/features/sessions/session-tabs.ts) for tab persistence.

## Highest-value next changes

These are proposed product work, separate from the fixes above.

| Order | Improvement                                             | User outcome                                                                                  | Definition of done                                                                                                                                                                                                    |
| ----- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | A global session/thread switcher                        | Return to any session or agent from the keyboard, including while the sidebar is collapsed.   | One shortcut that does not conflict with Go to file. Results show folder, session, agent and status. Recent items rank first. Enter navigates and Escape returns focus. Include pins and previous-session navigation. |
| 2     | A worktree inventory                                    | Understand every checkout and its owner before starting or cleaning up parallel work.         | List session, repository, branch, sandbox, dirty state, last successful save and running tasks. Separate archive, stop, release local checkout and permanent deletion. Never silently remove unsaved work.            |
| 3     | An attention inbox                                      | Handle approvals, failed tools, questions and completed changes across sessions in one place. | Each item explains the blocker and offers the action that resolves it. Read status is separate from unresolved status. Taking action returns to the same conversation and diff position.                              |
| 4     | Explicit execution context for agent threads            | Know which files and processes parallel agents can affect.                                    | Show the shared worktree and target agent beside the composer. Persist the chosen thread, conversation position, terminal directory and open file when switching sessions.                                            |
| 5     | Session organization independent of execution placement | Move and label sessions without accidentally moving their files or changing access.           | Folder changes are explicit listing operations; sandbox movement is a separate operation. Define behavior for private/shared sessions and archived folders. Add bulk archive and restore with undo.                   |
| 6     | A recoverable worktree lifecycle                        | Resume after a crash or offline move with confidence about what was preserved.                | Surface the last successful checkpoint and any unsaved gap. Keep a journal of preparation/move/cleanup. Make operations retryable. Test interruption at each boundary. Show dependencies rebuilding as its own state. |
| 7     | A dependable review-to-delivery loop                    | Move from an agent result to verified changes and a PR without losing context.                | Tie checks and review comments to the exact worktree revision. Keep file selection and diff position. Show what changed since the last review and which checks must rerun.                                            |

Start with the switcher and inventory. They connect the pieces Shuttle already has and make
parallel work understandable before adding more agent behavior.

## Engineering follow-through

- Keep one shared transition implementation for workspace lifecycle rules as the engine thread,
  engine projection and browser projection evolve. Restore currently follows the repository's
  existing three readers. Parity tests should prevent them drifting.
- Define tab acknowledgment by operation identity if concurrent editing across browsers grows.
  Comparing an entire optimistic overlay to a projection cannot explain individual conflicting
  operations or transport acknowledgments. Preserve server ordering when designing that change.
- Add a persistent browser regression suite for navigation, rename focus, archive recovery,
  optimistic failures, keyboard shortcuts and narrow layouts. Existing replay tools provide a
  good starting point. This review used temporary fixtures and fault injection, then removed them.
- Measure search and switching against the existing large workspace fixture. Track navigation
  latency, unnecessary sandbox wakeups and time to find a blocked session before choosing a
  rendering or caching optimization.

## Compatibility and limits

Deploy the engine support before the new UI. Restore adds a session endpoint, workspace events and signals. Hosts that exhaustively read the catalogue must account for the new events.
Restoring an older archive cannot recreate scratch storage already deleted by an earlier release.
Saved workspace summaries may omit branch/dirty information, so the inspector does not claim a
clean working tree when those fields are absent. The UI shows sandbox paths, which may differ
from paths visible directly on a desktop host.

Production sandbox moves, authenticated sharing and live vendor agents were not exercised here.
Their existing automated tests were included in verification where the environment supports them.
