import { z } from 'zod'

import { AgentMode } from '@shuttle/api'
import { defineAgent } from '@swirls/looms/agent'

import type { EngineEnv } from '../env'
import { readAgentPolicy, taskMode } from '../session/agent-policy'
import { skillsInstructions, STANDING } from '../team/instructions'
import { createInspectBrowserTool, INSPECT_BROWSER_INSTRUCTIONS } from '../tools/browser'
import { createSandboxTools } from '../tools/sandbox'

/** The skills sentence as the worker's instructions take it: one line, or none. */
function skillsLines(env: EngineEnv, runId: string): string[] {
  const skills = skillsInstructions(env, runId)

  return skills === null ? [] : [skills]
}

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
      STANDING.worktree,
      'Do not switch branches, create branches, or rebase — the conductor manages stacked PR layers. Edit whatever layer is currently checked out.',
      STANDING.repos,
      'Use read_file, edit_file, write_file, grep, bash, and git_diff.',
      'Files the user attached are saved in the sandbox at the paths the task names; read_file is for text, so inspect images and other media with bash tools.',
      STANDING.sharing,
      STANDING.workspaceOnly,
      // Only where the host gives sessions skills, so no other worker goes looking for a file
      // that is never there.
      ...skillsLines(env, runId),
      STANDING.container,
      STANDING.bun,
      'Be fast and economical with turns: batch independent read_file or write_file calls in parallel in the same turn, and combine related read-only shell probes into a single bash command instead of issuing one tiny command per turn.',
      'Do not spend dozens of turns grepping `node_modules/` type definitions one command at a time — check installed skills and existing starter files in the worktree first, and write code directly.',
      'Do not install headless browsers (Playwright, Puppeteer, Chromium), native image pipelines (sharp), or system packages via apt-get, and do not spend turns scraping external image sites — verify running HTTP servers quickly with curl against /healthz and primary routes.',
      STANDING.servers,
      INSPECT_BROWSER_INSTRUCTIONS,
      STANDING.browserTab,
      STANDING.localhost,
      STANDING.secureSockets,
      'Prefer small, correct edits. Stay focused on a clean, shippable implementation: once your build, typecheck, and `curl -sf -m 10` smoke checks on `/healthz` and primary routes pass, stop and summarize what you changed — do not spend extra turns re-reading every file you just wrote for speculative polish passes or reverse-engineering compiled bundles (`.output/`, `dist/`, internal RPC wire formats).',
      STANDING.uncommitted,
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
