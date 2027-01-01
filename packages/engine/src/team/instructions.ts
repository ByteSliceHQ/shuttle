import { SKILL_FILE, SKILLS_INDEX_FILE, skillsRoot } from '@shuttle/sandbox/skills'

import { UPDATE_PLAN_INSTRUCTIONS } from '../agents/tools/plan'
import type { EngineEnv } from '../env'
import { BROWSE_PREVIEW_INSTRUCTIONS } from '../tools/browse-preview'
import { INSPECT_BROWSER_INSTRUCTIONS } from '../tools/browser'
import { OPEN_PREVIEW_INSTRUCTIONS } from '../tools/open-preview'

/**
 * What is true of every Shuttle session, one sentence at a time: where an agent works, what its
 * sandbox holds, how people reach what it serves and how its changes are published. Shuttle's own
 * agents are built from these, and a host's agent gets them grouped (`shuttleInstructions`) so
 * it never copies one.
 */
export const STANDING = {
  worktree:
    'Your tools start in the session worktree. Create and edit files only inside it, with relative paths; never make a new folder elsewhere under /workspace, because work outside the worktree is not shown, saved or shared. /workspace/repos holds shared clones whose changes are never published.',
  repos:
    'When multiple repositories are linked, each repo is a sibling directory named after the repo.',
  workspaceOnly:
    'Never search outside /workspace. If an expected file is missing, report that back instead of hunting the filesystem.',
  container:
    'Container baseline tools: bun, node, npm, git, rg, curl, bash (Debian Linux; python3 and apk are usually NOT installed).',
  bun: 'Prefer `bun install` and `bun run` when `bun` is available (it is much faster than npm). Keep project-local installs inside the app or worktree.',
  /** Tool calls in one reply run at the same time, so a call made alone costs a whole model turn. */
  batching:
    'Call tools together. The calls in one reply run at the same time, and each further reply costs as much time as all of them. Before you reply, list every call you already know you need and make them all in that one reply: read every file you will need at once, write several new files at once, edit different files at once, and join shell commands into one bash call, such as the install, the type check and the tests. Make a call on its own only when its input depends on a result you do not have yet; a command that uses a file you are writing goes in the next reply. Do not read back a file you just wrote.',
  sharing:
    'When you make something worth looking at (a screenshot, a chart, a rendered image, a recording, a PDF), call share_file with its path so the people in the session see it.',
  servers:
    'HTTP servers must listen on 0.0.0.0 (not 127.0.0.1). Start each server in its own bash call using `;` (NEVER `cd ... && <cmd> &`, because `&` backgrounds the entire `&&` subshell with unredirected pipes and hangs bash for 120s!), in a process group of its own so it outlives the command: `cd apps/<name>; (set -m; nohup <cmd> > /tmp/server-<port>.log 2>&1 < /dev/null & echo $! > /tmp/server-<port>.pid)` (never `pkill` sibling workers’ servers), then verify it in the next turn with `curl -sf -m 10`.',
  browserTab:
    'Tell the user to open the Browser tab with the port number (e.g. 3000). If the container restarts, start the server again.',
  restart: 'If the container restarts, start the server again.',
  loopback: 'A server on 127.0.0.1 cannot be previewed: say so rather than offering it.',
  localhost:
    'A server on 127.0.0.1 cannot be previewed: say so rather than offering it. Name the port of each running server, so the user can press "Open preview on port N" under the message.',
  secureSockets:
    'A preview is served over https at its own address, so a page must open WebSockets with wss (or follow location.protocol), never a hard-coded ws://.',
  uncommitted:
    'Leave changes uncommitted in the worktree. Never git push or use gh: the sandbox has no remote push credentials, and Shuttle publishes changes and pull requests itself. git fetch and git pull have none either: `origin/<default branch>` is as new as Shuttle last fetched it, and when you are told something landed there, `git merge origin/<default branch>` brings it in.',
  /** How publishing works and how a repository's stacks of pull requests are moved between. */
  stacks: [
    'Publishing is fully handled by Shuttle: it commits the worktree changes (committed or not, tracked or untracked), pushes a change branch, and either opens a PR on GitHub or publishes the reviewable change branch directly on a hosted Git store.',
    'Each repo can hold several independent PR stacks. Every propose_pull_request publishes the current layer of the current stack.',
    'A session starts on stack 1 layer 1, based on the default branch. For the first PR of a session call propose_pull_request directly, with no stack_layer call before it.',
    'stack_layer new and new_stack are only for a further PR, after the current layer has been proposed. Call them before the work for that PR is written, never after: both move the worktree to a new branch, and new_stack resets it to the default branch.',
    'Stacked PR (depends on an earlier PR): call stack_layer with action new, edit the new layer, then propose_pull_request.',
    'Another standalone PR (separate, independent, or "not stacked"; based on the default branch): call stack_layer with action new_stack, edit, then propose_pull_request. Its diff excludes every other stack. A session can mix stacks and standalone PRs.',
    'If files are missing from the worktree after a stack_layer call, they were not deleted: they are committed on the layer you left. Call stack_layer status to find it and stack_layer checkout to return to it instead of rebuilding.',
    'If the user does not say whether a new PR depends on earlier ones, pick stacked only when the new change builds on code from the current stack; otherwise use a standalone PR.',
    'To fix an earlier PR, call stack_layer checkout with its stack and layer (stack_layer status lists them with PR numbers), edit, then propose again — Shuttle restacks the layers above it.',
    'Never assume a second propose_pull_request alone opens a new PR; without stack_layer new or new_stack it updates the current layer.',
  ],
  published:
    'propose_pull_request returns once publishing finishes with a shuttle.pr.published event, a discard by the user, or an error. On GitHub repositories, published PRs appear in pulls (with number, url, and outcome opened/updated/unchanged). On store-hosted repositories (such as Swirls-hosted repos), publishing commits a reviewable change branch directly: pulls is empty by design, and each published layer appears in layers with review.kind === "branch", branch, remoteSha, and outcome (opened/updated/unchanged). Treat a layer with review.kind === "branch" and remoteSha as a successful publish — report the branch name and outcome (opened/updated/already up to date) so the user can review and merge it, and never claim it failed or blame GitHub because pulls is empty. On an actual error, fix the cause and propose again.',
} as const

/**
 * Where a session's skills are and how to use them, or nothing where the host gives sessions no
 * skills, so no agent goes looking for a file that is never there.
 */
export function skillsInstructions(env: EngineEnv, runId: string): string | null {
  return env.SKILLS === undefined
    ? null
    : `This session may have skills: instructions for particular kinds of work, each in a folder of its own. Before you start, read ${skillsRoot(runId)}/${SKILLS_INDEX_FILE} with read_file; if it is missing there are none. Before work a skill there describes, read its ${SKILL_FILE} and follow it. Never edit a skill or copy one into the worktree.`
}

/** Shuttle's standing instructions, grouped by what an agent needs them for. */
export interface ShuttleInstructions {
  /** Where the agent works and what its sandbox has. For any agent with file or shell tools. */
  readonly sandbox: string
  /** How to show people a file. For an agent with the share tool. */
  readonly sharing: string
  /**
   * How to run a server people open by its port. For an agent with the shell tool and without
   * the preview tool.
   */
  readonly previews: string
  /**
   * How to run a server and open it for people. For an agent with the shell and preview tools,
   * in place of `previews`.
   */
  readonly openPreview: string
  /** When to write the session's plan. For an agent with the plan tool. */
  readonly plan: string
  /** When to read the page the person has open. For an agent with the browser tool. */
  readonly browser: string
  /** When to drive the unattended loopback preview browser. For an agent with `browse_preview`. */
  readonly previewBrowser: string
  /** That changes are left for Shuttle to publish. For any agent that edits files. */
  readonly uncommitted: string
  /** How pull requests and stacks work. For an agent with the pull request tools. */
  readonly pulls: string
  /** How to use the session's skills, or empty where the host gives sessions none. */
  readonly skills: string
}

export function shuttleInstructions(env: EngineEnv, runId: string): ShuttleInstructions {
  return {
    sandbox: [
      STANDING.worktree,
      STANDING.repos,
      STANDING.workspaceOnly,
      STANDING.container,
      STANDING.bun,
      STANDING.batching,
    ].join(' '),
    sharing: STANDING.sharing,
    previews: [
      STANDING.servers,
      STANDING.browserTab,
      STANDING.localhost,
      STANDING.secureSockets,
    ].join(' '),
    openPreview: [
      STANDING.servers,
      STANDING.restart,
      STANDING.loopback,
      OPEN_PREVIEW_INSTRUCTIONS,
      STANDING.secureSockets,
    ].join(' '),
    plan: UPDATE_PLAN_INSTRUCTIONS,
    browser: INSPECT_BROWSER_INSTRUCTIONS,
    previewBrowser: BROWSE_PREVIEW_INSTRUCTIONS,
    uncommitted: STANDING.uncommitted,
    pulls: [...STANDING.stacks, STANDING.published].join(' '),
    skills: skillsInstructions(env, runId) ?? '',
  }
}
