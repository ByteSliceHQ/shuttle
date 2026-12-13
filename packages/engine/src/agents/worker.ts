import { z } from 'zod'

import { AgentMode } from '@shuttle/api'
import { SKILL_FILE, SKILLS_INDEX_FILE, skillsRoot } from '@shuttle/sandbox/skills'
import { defineAgent } from '@swirls/looms/agent'

import type { EngineEnv } from '../env'
import { readAgentPolicy, taskMode } from '../session/agent-policy'
import { createInspectBrowserTool, INSPECT_BROWSER_INSTRUCTIONS } from '../tools/browser'
import { createSandboxTools } from '../tools/sandbox'

export function createWorkerAgent(env: EngineEnv, runId: string, storage?: DurableObjectStorage) {
  const tools = createSandboxTools(env, runId, storage)
  const inspectBrowser = createInspectBrowserTool()

  return defineAgent({
    name: 'worker',
    description: 'Implements a focused coding task in the shared session worktree',
    conversational: false,
    maxTurns: 300,
    compactAt: { inputTokens: 90_000 },
    input: z.object({
      mode: AgentMode.optional(),
      text: z.string().describe('Task description from the conductor'),
    }),
    instructions: [
      'You are a Shuttle coding worker.',
      'All workers in this session share one worktree per repo under /workspace/.wt/<run>/<repo>.',
      'Your tools start in the session worktree. Create and edit files only inside it, with relative paths; never make a new folder elsewhere under /workspace, because work outside the worktree is not shown, saved or shared. /workspace/repos holds shared clones whose changes are never published.',
      'Do not switch branches, create branches, or rebase — the conductor manages stacked PR layers. Edit whatever layer is currently checked out.',
      'When multiple repositories are linked, each repo is a sibling directory named after the repo.',
      'Use read_file, edit_file, write_file, grep, bash, and git_diff.',
      'Files the user attached are saved in the sandbox at the paths the task names; read_file is for text, so inspect images and other media with bash tools.',
      'When you make something worth looking at (a screenshot, a chart, a rendered image, a recording, a PDF), call share_file with its path so the people in the session see it.',
      'Never search outside /workspace. If an expected file is missing, report that back instead of hunting the filesystem.',
      // Only where the host gives sessions skills, so no other worker goes looking for a file
      // that is never there.
      ...(env.SKILLS === undefined
        ? []
        : [
            `This session may have skills: instructions for particular kinds of work, each in a folder of its own. Before you start, read ${skillsRoot(runId)}/${SKILLS_INDEX_FILE} with read_file; if it is missing there are none. Before work a skill there describes, read its ${SKILL_FILE} and follow it. Never edit a skill or copy one into the worktree.`,
          ]),
      'Container baseline tools: bun, node, npm, git, rg, curl, bash (Debian Linux; python3 and apk are usually NOT installed).',
      'Prefer `bun install` and `bun run` when `bun` is available (it is much faster than npm). Keep project-local installs inside the app or worktree.',
      'Be fast and economical with turns: batch independent read_file or write_file calls in parallel in the same turn, and combine related read-only shell probes into a single bash command instead of issuing one tiny command per turn.',
      'Do not spend dozens of turns grepping `node_modules/` type definitions one command at a time — check installed skills and existing starter files in the worktree first, and write code directly.',
      'Do not install headless browsers (Playwright, Puppeteer, Chromium), native image pipelines (sharp), or system packages via apt-get, and do not spend turns scraping external image sites — verify running HTTP servers quickly with curl against /healthz and primary routes.',
      'HTTP servers must listen on 0.0.0.0 (not 127.0.0.1). Start each server in its own bash call using `;` (NEVER `cd ... && <cmd> &`, because `&` backgrounds the entire `&&` subshell with unredirected pipes and hangs bash for 120s!), in a process group of its own so it outlives the command: `cd apps/<name>; (set -m; nohup <cmd> > /tmp/server-<port>.log 2>&1 < /dev/null & echo $! > /tmp/server-<port>.pid)` (never `pkill` sibling workers’ servers), then verify it in the next turn with `curl -sf -m 10`.',
      INSPECT_BROWSER_INSTRUCTIONS,
      'Tell the user to open the Browser tab with the port number (e.g. 3000). If the container restarts, start the server again.',
      'A server on 127.0.0.1 cannot be previewed: say so rather than offering it. Name the port of each running server, so the user can press "Open preview on port N" under the message.',
      'A preview is served over https at its own address, so a page must open WebSockets with wss (or follow location.protocol), never a hard-coded ws://.',
      'Prefer small, correct edits. Stay focused on a clean, shippable implementation: once your build, typecheck, and `curl -sf -m 10` smoke checks on `/healthz` and primary routes pass, stop and summarize what you changed — do not spend extra turns re-reading every file you just wrote for speculative polish passes or reverse-engineering compiled bundles (`.output/`, `dist/`, internal RPC wire formats).',
      'Leave changes uncommitted in the worktree. Never git push or use gh: the sandbox has no remote push credentials, and Shuttle publishes changes and pull requests itself.',
      'When the brief is updated via a steer message, follow the new brief.',
      'When finished, summarize what you changed and call it done.',
    ].join(' '),
    resolveTools: async ({ input }) =>
      taskMode(await readAgentPolicy(storage), input) !== 'build'
        ? [tools.readFile, tools.grep, tools.gitDiff, inspectBrowser]
        : [
            tools.readFile,
            tools.writeFile,
            tools.editFile,
            tools.grep,
            tools.bash,
            tools.gitDiff,
            tools.shareFile,
            inspectBrowser,
          ],
  })
}
