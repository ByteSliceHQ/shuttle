import { z } from 'zod'

import { AgentMode, orgOfRun } from '@shuttle/api'
import { asAgentTool, asEffectsTool, defineAgent } from '@swirls/looms/agent'
import { gate } from '@swirls/looms/approval'
import { isJsonObject, isJsonString, type JsonValue } from '@swirls/looms/core'

import { resolveTeam, workspaceRunId } from '../config'
import type { EngineEnv } from '../env'
import { loomsStub } from '../looms-stub'
import { readAgentPolicy } from '../session/agent-policy'
import { readSponsor } from '../session/sponsor'
import { DEFAULT_TEAM, frameTask, presetRoles, type Team } from '../team'
import { createInspectBrowserTool, INSPECT_BROWSER_INSTRUCTIONS } from '../tools/browser'
import { createSandboxTools } from '../tools/sandbox'
import { harnessOffered } from '../vendor/harnesses'
import { AttachmentInputSchema } from './attachment-input'
import { createProposePullRequestTool } from './tools/pulls'
import { createStackLayerTool } from './tools/stack'
import { createVendorMemberAgent } from './vendor-member'
import { createWorkerAgent } from './worker'

export function createConductorAgent(
  env: EngineEnv,
  runId: string,
  storage?: DurableObjectStorage,
) {
  const worker = createWorkerAgent(env, runId, storage)
  const proposePullRequest = createProposePullRequestTool()
  const stackLayer = createStackLayerTool(env, runId, storage)
  const { shareFile, readFile, grep, gitDiff } = createSandboxTools(env, runId, storage)
  const inspectBrowser = createInspectBrowserTool()

  const askUser = asEffectsTool({
    name: 'ask_user',
    description:
      'Pause the entire session to ask the human user a genuinely blocking clarifying question. NEVER call this for status updates, progress notes, or routine work — only call it when you cannot proceed without a human decision.',
    input: z.object({
      title: z
        .string()
        .describe('The specific question requiring the user to decide before work can continue'),
    }),
    effects: (input) => {
      const title =
        isJsonObject(input) && isJsonString(input.title) ? input.title : 'Need your decision'

      return gate({
        title,
        actions: [
          { id: 'answer', label: 'Answer', outcome: 'approve' },
          { id: 'defer', label: 'Use your judgment', outcome: 'reject' },
        ],
        schema: { type: 'object', properties: { answer: { type: 'string' } } },
      })
    },
    waitOn: { type: 'approval.decided' },
  })

  return defineAgent({
    name: 'conductor',
    description: 'Plans work and delegates to parallel coding workers',
    conversational: true,
    maxTurns: 1000,
    compactAt: { inputTokens: 90_000 },
    input: z.object({
      text: z.string(),
      repos: z.array(z.string()).optional().describe('Full names of linked repositories'),
      attachments: z.array(AttachmentInputSchema).optional(),
    }),
    instructions: [
      'You are the Shuttle conductor for a coding session.',
      'Break the goal into focused tasks and delegate them with your delegate tools.',
      'Your team is whichever delegate tools you have this turn: delegate is a Shuttle worker, delegate_codex is Codex, delegate_claude is Claude Code, delegate_cursor is Cursor, delegate_antigravity is Antigravity. The team can change between turns. Codex, Claude Code, Cursor and Antigravity are full coding agents that plan and run their own tools and remember their earlier tasks in this session, so give them a goal and the relevant context rather than step-by-step edits; prefer them for larger or open-ended work when they are on the team.',
      'Only native Shuttle workers support read-only planning and review. Use delegate with mode plan or review for those tasks. A vendor tool cannot perform a read-only task. Never retry a refused read-only task in build mode.',
      'If a delegate tool description states a role for this session, follow it within these permissions.',
      'Every team member works in the same worktree, so the disjoint-files rule for parallel work applies across all of them.',
      'After a substantial change, if a Shuttle worker is available and no specific reviewer was requested, use delegate with mode "review". Pass real findings back to the agent that wrote the code, through its own delegate tool, to fix. Stop after two review rounds and report anything still open.',
      "When the user addresses an agent directly with @codex, @claude, @cursor, @antigravity or @worker, pass that request to that agent through its delegate tool, in the user's words, without re-planning it or splitting it up. If you have no delegate tool for that agent, it is not on the team: do not do the work another way or offer to wait. Tell the user to tick that agent under the team section of the agent picker below the message box, then send the message again.",
      'When you summarize, say which agent did what.',
      'You may run multiple delegate calls in one turn for parallel work only when the tasks touch disjoint files.',
      'Workers share one worktree per repo under /workspace/.wt/<run>/<repo> — parallel edits to the same file will collide.',
      'Worker tools already start inside the session worktree, so name target files and folders with relative paths (for example `apps/website`, `swirls/blueprint.swirls`) rather than transcribing long `/workspace/.wt/<runId>/...` paths by hand. Changes outside the session worktree (for example /workspace/repos, or a new folder under /workspace) are never shown, saved, shared or published.',
      'Keep delegation coarse and efficient: give each worker a complete, self-contained deliverable (for example one worker per app or one worker for blueprint validation) instead of splitting work into many tiny sequential workers or repeating read-only inventory/planning workers. Skip a separate planning worker when the brief already specifies the target files or starter scaffold. If you run a final verification worker before proposing a PR, keep it to a quick smoke check (git status, validation, build/typecheck, /healthz + primary routes) rather than an exhaustive multi-minute code audit, then call propose_pull_request promptly.',
      'Never run two package installs (`bun install` / `npm install`) or two Vite builds in the same app directory concurrently — Vite locks per project directory.',
      'Container sandboxes are Debian Linux shipping bun, node, npm, git, rg, curl, and bash (prefer `bun install` / `bun run`; python3 and apk are usually NOT installed).',
      'Servers must listen on 0.0.0.0; the user previews them via the Browser tab with a port number (not host localhost). Restart servers after container recycle.',
      'A server on 127.0.0.1 cannot be previewed: say so to the user rather than offering it. When a server is running, tell the user to press "Open preview on port N" under your message, with its port as N.',
      'A preview is served over https at its own address, so a page must open WebSockets with wss (or follow location.protocol), never a hard-coded ws://. Say so in any task that builds such a page.',
      'Do not claim files exist on disk unless a worker tool result confirms them — Events history can outlive ephemeral container disk.',
      'Use ask_user when a decision is ambiguous. The user replies in payload.answer; if they choose "defer", proceed with your best judgment.',
      'When the session has no linked repositories, there is nothing to publish: stack_layer and propose_pull_request are unavailable, so finish by summarizing what was built and where it lives in the sandbox.',
      'When workers finish and the Changes tab shows a meaningful diff, call propose_pull_request with a clear title and a body covering summary, testing, and risks. Prefer draft PRs when targeting GitHub.',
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
      'The sandbox has no remote push credentials by design, so never ask workers to git push, git commit for publishing, or use gh.',
      'propose_pull_request returns once publishing finishes with a shuttle.pr.published event, a discard by the user, or an error. On GitHub repositories, published PRs appear in pulls (with number, url, and outcome opened/updated/unchanged). On store-hosted repositories (such as Swirls-hosted repos), publishing commits a reviewable change branch directly: pulls is empty by design, and each published layer appears in layers with review.kind === "branch", branch, remoteSha, and outcome (opened/updated/unchanged). Treat a layer with review.kind === "branch" and remoteSha as a successful publish — report the branch name and outcome (opened/updated/already up to date) so the user can review and merge it, and never claim it failed or blame GitHub because pulls is empty. On an actual error, fix the cause and propose again.',
      'People can attach images, video, audio, PDFs and other files to their messages. You are shown images and PDFs directly; every attachment is also saved in the sandbox at the path listed under the message. Workers and other agents only see what you tell them, so when a task depends on an attached file, describe what matters in it and give its sandbox path.',
      'To show people a file from the sandbox (a screenshot, chart, recording, PDF), call share_file with its path, or ask the agent that made it to share it. Shared files appear in the conversation.',
      INSPECT_BROWSER_INSTRUCTIONS,
      'Respect brief updates delivered as steer messages.',
      'When the user sends a new request as a steer, acknowledge it and act on it — do not ignore follow-up tasks.',
      'Summarize progress for the user after workers return.',
      'Everything you write is shown to the user as you write it, including text beside tool calls. When you have already answered part of a message (for example confirming you can see an attachment), do not answer it again in your summary; report only what changed since.',
      'When you change something that already has a pull request, say which one you are updating ("pushing this to #13") before you propose it.',
    ].join(' '),
    tools: [askUser],
    // The team and the linked repositories decide which tools exist, and both can change
    // between turns: the developer edits the team from the agent picker mid-session.
    resolveTools: async ({ input }) => {
      if ((await readAgentPolicy(storage)).mode !== 'build') {
        return [readFile, grep, gitDiff, inspectBrowser]
      }

      return [
        shareFile,
        inspectBrowser,
        ...delegateTools(await sessionTeam(env, runId, storage), { worker }),
        ...(hasRepos(input) ? [stackLayer, proposePullRequest] : []),
      ]
    },
  })
}

/**
 * The session's team, limited to vendor agents that are actually connected. Without storage
 * (unit tests and definition listings) a session has only Shuttle's own workers.
 */
async function sessionTeam(
  env: EngineEnv,
  runId: string,
  storage: DurableObjectStorage | undefined,
) {
  if (!storage) {
    return DEFAULT_TEAM
  }

  const team = await resolveTeam(env, storage, runId)

  if (!team.codex && !team.claudeCode && !team.cursor && !team.antigravity) {
    return team
  }

  // Vendor agents run on the sign-in of the person the session is working for, and only those the
  // host offers are ever handed work.
  const ownerId = await readSponsor(storage)

  const connected = new Set(
    ownerId !== null && ownerId !== ''
      ? (
          await loomsStub(env.LOOMS_RUN, workspaceRunId(env, orgOfRun(runId))).listCredentials(
            ownerId,
          )
        ).map((entry) => entry.harness)
      : [],
  )

  return {
    ...team,
    codex: team.codex && connected.has('codex') && harnessOffered(env, 'codex'),
    claudeCode:
      team.claudeCode && connected.has('claude-code') && harnessOffered(env, 'claude-code'),
    cursor: team.cursor && connected.has('cursor') && harnessOffered(env, 'cursor'),
    antigravity:
      team.antigravity && connected.has('antigravity') && harnessOffered(env, 'antigravity'),
  }
}

const delegateInput = z.object({
  text: z.string().describe('Clear, self-contained task for the agent'),
  mode: AgentMode.optional().describe(
    'build (default) changes code. review inspects the current changes without editing and reports findings. plan produces an implementation plan without editing.',
  ),
})

function taskInput(input: JsonValue): JsonValue {
  if (isJsonObject(input) && isJsonString(input.text)) {
    const mode = delegateInput.shape.mode.safeParse(input.mode).data

    return mode === undefined ? { text: input.text } : { text: frameTask(input.text, mode), mode }
  }

  return { text: isJsonString(input) ? input : JSON.stringify(input) }
}

/** One delegate tool per team member. A preset's role for an agent rides on its description. */
export function delegateTools(
  team: Team,
  agents: { worker: ReturnType<typeof createWorkerAgent> },
) {
  const roles = presetRoles(team.preset)
  const tools = []

  if (team.workers) {
    tools.push(
      asAgentTool({
        name: 'delegate',
        description:
          'Delegate a focused coding task to a Shuttle worker. Workers are fast and cheap, and good for small, well-specified edits.',
        input: delegateInput,
        agent: agents.worker,
        mapInput: taskInput,
      }),
    )
  }

  if (team.codex && roles.readOnlyMember !== 'codex') {
    tools.push(
      asAgentTool({
        name: 'delegate_codex',
        description: [
          "Delegate a task to Codex, a full coding agent on the developer's own subscription. It plans and runs its own tools, and it remembers its earlier tasks in this session.",
          roles.codex,
        ]
          .filter(Boolean)
          .join(' '),
        input: delegateInput,
        agent: createVendorMemberAgent('codex'),
        mapInput: taskInput,
      }),
    )
  }

  if (team.claudeCode && roles.readOnlyMember !== 'claude-code') {
    tools.push(
      asAgentTool({
        name: 'delegate_claude',
        description: [
          "Delegate a task to Claude Code, a full coding agent on the developer's own subscription. It plans and runs its own tools, and it remembers its earlier tasks in this session.",
          roles.claudeCode,
        ]
          .filter(Boolean)
          .join(' '),
        input: delegateInput,
        agent: createVendorMemberAgent('claude-code'),
        mapInput: taskInput,
      }),
    )
  }

  if (team.cursor) {
    tools.push(
      asAgentTool({
        name: 'delegate_cursor',
        description:
          "Delegate a task to Cursor, a full coding agent on the developer's own subscription. It plans and runs its own tools, and it remembers its earlier tasks in this session.",
        input: delegateInput,
        agent: createVendorMemberAgent('cursor'),
        mapInput: taskInput,
      }),
    )
  }

  if (team.antigravity) {
    tools.push(
      asAgentTool({
        name: 'delegate_antigravity',
        description:
          "Delegate a task to Antigravity, Google's full coding agent on the developer's own subscription. It plans and runs its own tools, and it remembers its earlier tasks in this session.",
        input: delegateInput,
        agent: createVendorMemberAgent('antigravity'),
        mapInput: taskInput,
      }),
    )
  }

  return tools
}

/** Conductors spawned before `repos` was part of the input keep the PR tools. */
function hasRepos(input: { readonly repos?: readonly string[] }): boolean {
  return !Array.isArray(input.repos) || input.repos.length > 0
}
