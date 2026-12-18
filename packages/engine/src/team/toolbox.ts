import { createAskUserTool } from '../agents/tools/ask'
import { createProposePullRequestTool } from '../agents/tools/pulls'
import { createStackLayerTool } from '../agents/tools/stack'
import type { EngineEnv } from '../env'
import { createInspectBrowserTool } from '../tools/browser'
import { createHistoryTools } from '../tools/history'
import { createSandboxTools } from '../tools/sandbox'
import type { TeamTool } from './grant'

/** What an agent's declaration is built from for one run: the session's own run and storage. */
export interface TeamRun {
  readonly env: EngineEnv
  readonly runId: string
  /** The run's storage. Absent where definitions are only listed, and in unit tests. */
  readonly storage?: DurableObjectStorage
}

/**
 * Shuttle's own tools for one run, each marked with whether it reads or writes. An agent's
 * declaration picks from these, so a host's agent works in the session's sandbox, shows people
 * files and proposes pull requests the way Shuttle's own agents do.
 */
export interface ShuttleToolbox {
  /** `read_file`, `write_file`, `edit_file`, `grep` and `git_diff`, in the session worktree. */
  readonly files: readonly TeamTool[]
  /** `bash`, in the session worktree. */
  readonly shell: TeamTool
  /** `inspect_browser`: the page the person has open in the Browser tab. */
  readonly browser: TeamTool
  /** `share_file`: shows people a file from the sandbox in the conversation. */
  readonly share: TeamTool
  /** `stack_layer` and `propose_pull_request`. Publishing still waits on its approval gate. */
  readonly pulls: readonly TeamTool[]
  /** `ask_user`: pauses the session on a question only a person can answer. */
  readonly ask: TeamTool
  /** `session_status`, `query_events`, `run_tree` and `friction`: what the session has done. */
  readonly history: readonly TeamTool[]
}

export function createToolbox(run: TeamRun): ShuttleToolbox {
  const sandbox = createSandboxTools(run.env, run.runId, run.storage)
  const history = createHistoryTools(run.env, run.runId)

  return {
    files: [
      { tool: sandbox.readFile, access: 'read' },
      { tool: sandbox.writeFile, access: 'write' },
      { tool: sandbox.editFile, access: 'write' },
      { tool: sandbox.grep, access: 'read' },
      { tool: sandbox.gitDiff, access: 'read' },
    ],
    shell: { tool: sandbox.bash, access: 'write' },
    browser: { tool: createInspectBrowserTool(), access: 'read' },
    share: { tool: sandbox.shareFile, access: 'write' },
    pulls: [
      { tool: createStackLayerTool(run.env, run.runId, run.storage), access: 'write' },
      { tool: createProposePullRequestTool(), access: 'write' },
    ],
    ask: { tool: createAskUserTool(), access: 'read' },
    history: [
      { tool: history.sessionStatus, access: 'read' },
      { tool: history.queryEvents, access: 'read' },
      { tool: history.runTree, access: 'read' },
      { tool: history.friction, access: 'read' },
    ],
  }
}
