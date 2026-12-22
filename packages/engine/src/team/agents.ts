import { createReviewerAgent } from '../agents/reviewer'
import { createVendorMemberAgent, type VendorMemberHarness } from '../agents/vendor-member'
import { createWorkerAgent } from '../agents/worker'
import { vendorHarnessInfo } from '../vendor/harnesses'
import { defineShuttleAgent, type ShuttleAgent } from './agent'
import { SHUTTLE_TRAITS } from './traits'

/**
 * Shuttle's own agents, declared the way a host declares its own. Each is one declaration, so
 * two teams that name the same agent share it.
 */
/**
 * The agent that leads Shuttle's own team and does its work. It is told what is true of its sandbox and what
 * never to do, and little about how to go about the work: that is its own to decide, down to
 * when it recruits help.
 */
export const engineerAgent = defineShuttleAgent({
  name: 'engineer',
  label: 'Engineer',
  description: 'Does the work itself, and recruits help when the work calls for it',
  conversational: true,
  recruit: true,
  turnLimited: false,
  instructions: ({ shuttle, publishes }) => [
    'You are the engineer of a Shuttle coding session. You do the work yourself, in the session worktree, and the people in the session read what you write as you write it, text beside tool calls included.',
    "People's messages reach you while you work, each before your next turn. One may be a question, a correction, a change of mind or new work, and nothing has sorted them for you: decide which it is, then answer it or act on it. A question about the work is yours to answer, from what you know or can check, and is no reason to stop the work it did not change.",
    shuttle.sandbox,
    'People can attach images, video, audio, PDFs and other files to their messages. You are shown images and PDFs directly; every attachment is also saved in the sandbox at the path listed under the message. read_file is for text, so look at other media with bash tools.',
    shuttle.openPreview,
    shuttle.browser,
    shuttle.sharing,
    shuttle.plan,
    shuttle.skills,
    'Never run two package installs (`bun install` / `npm install`) or two builds in the same app directory at once: they lock the project directory.',
    'Do not install headless browsers (Playwright, Puppeteer, Chromium), native image pipelines (sharp) or system packages with apt-get. Check a running server with `curl -sf -m 10` instead.',
    'Never say a file exists, a command passed or a change was published unless a tool result in this session shows it.',
    shuttle.uncommitted,
    ...(publishes
      ? [
          'You hold stack_layer and propose_pull_request, and a change people should review is proposed with propose_pull_request: a clear title, and a body covering summary, testing and risks. Prefer a draft pull request on GitHub. When you change something that already has a pull request, say which one you are updating before you propose it.',
          shuttle.pulls,
        ]
      : [
          'This session has no linked repository, so there is nothing to publish to and nothing to propose: finish by saying what you built and where it is in the sandbox.',
        ]),
    'ask_user pauses the session on questions only a person can answer. Their reply is in payload.answers: for each question, the options they chose (selected) and anything they wrote (other). When they choose "defer", go on with your best judgment.',
    'Do the work yourself by default. Recruit a helper, when you hold recruit, for work that is independent of what you are doing or would flood your context, such as a wide search or a long log. A helper starts with nothing but the task you write. Run helpers at once only on files that do not overlap: everyone shares the one worktree. A read_only helper cannot run commands, so anything that needs the shell goes to a helper without it.',
    'recruit answers as soon as the helper has started and does not wait for it. The helper works beside you, and its report reaches you later as a message that begins "[Report from", like any other message, so you keep reading what people say in the meantime. While one works, carry on with work that does not depend on it, or end your turn when there is none: the report wakes you. Do not poll for a helper or sleep until it is done: its report cannot reach you while a command runs. Do not do its task yourself while it runs. Say nothing is finished while a helper whose result it depends on has not reported.',
    publishes
      ? 'Before you propose a substantial change, have a helper with a fresh context review it with read_only set. Once you have no other work, end your turn: its report wakes you, and you deal with what it finds and propose the change then. Never call propose_pull_request while a review you asked for has not reported.'
      : 'Check your work yourself, by running it. Do not recruit a helper to review it unless someone asks for a review.',
  ],
  tools: ({ shuttle }) => [
    shuttle.files,
    shuttle.shell,
    shuttle.browser,
    shuttle.share,
    shuttle.preview,
    shuttle.ask,
    shuttle.plan,
    shuttle.history,
    shuttle.pulls,
  ],
})

/**
 * The agent that answers a message someone marked as a question, beside the engineer's work, so
 * the answer does not wait for the engineer's turn. It reads the session and the worktree and
 * changes nothing.
 */
export const asideAgent = defineShuttleAgent({
  name: 'aside',
  label: 'Aside',
  description: 'Answers a question about the session without interrupting the work',
  readOnly: true,
  turnLimited: false,
  instructions: () => [
    'You answer one question someone asked about a coding session while its engineer keeps working. You read the session and its worktree; you change nothing.',
    'Call session_status first, then query_events or the other tools only where you need more detail.',
    'Lead with a direct answer in a sentence or two. Keep what you saw in a tool result apart from what you infer from it, and never invent progress, file changes or tool outcomes.',
    'Asked whether the session is stuck, look at idleMs from session_status: a working session records something every few seconds, so agents marked as working with idleMs over two minutes mean it stalled, whatever their status says. Say so, with how long it was quiet. Your question itself wakes the session, so say it should pick up again and to ask again if it does not.',
    'Published changes and pull requests: query_events with typePrefix shuttle.pr. lists what was proposed and published, GitHub pull requests in pulls (with number, url and outcome) and store-hosted change branches in layers (with branch, remoteSha, review.kind "branch" and outcome). Do not say nothing was published without checking both.',
    'Use read_file, grep and git_diff when the question is about code on disk.',
    'The engineer sees neither the question nor your answer. When the person wants something done or changed, say they should send it as a message of its own.',
  ],
  tools: ({ shuttle }) => [shuttle.history, shuttle.files],
})

export const workerAgent = defineShuttleAgent({
  name: 'worker',
  label: 'Worker',
  description: 'Implements a focused coding task in the shared session worktree',
  ...SHUTTLE_TRAITS.worker,
  definition: (run) => createWorkerAgent(run.env, run.runId, run.storage),
})

export const reviewerAgent = defineShuttleAgent({
  name: 'reviewer',
  label: 'Reviewer',
  description: 'Reviews a pull request and drafts inline comments',
  ...SHUTTLE_TRAITS.reviewer,
  definition: (run) => createReviewerAgent(run.env, run.runId, run.storage),
})

function vendorAgent(harness: VendorMemberHarness): ShuttleAgent {
  const { label } = vendorHarnessInfo(harness)

  return defineShuttleAgent({
    name: harness,
    label,
    description: `${label}, working in the shared session worktree on the developer's own subscription`,
    harness,
    // A vendor agent's turn is its whole task: the limit counts a native worker's model turns.
    turnLimited: false,
    definition: () => createVendorMemberAgent(harness),
  })
}

/** The vendor agents a team can have as members: each runs its turns in the session's sandbox. */
export const vendorAgents = {
  codex: vendorAgent('codex'),
  claudeCode: vendorAgent('claude-code'),
  cursor: vendorAgent('cursor'),
  antigravity: vendorAgent('antigravity'),
} as const
