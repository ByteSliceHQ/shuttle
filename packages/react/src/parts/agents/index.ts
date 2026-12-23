/** The session's agents as parts. See `docs/parts.md`. */
import * as agent from './agent'
import { All, Count, Rows, System, Tree } from './list'
import { Root } from './root'

export const Agents = {
  Root,
  Count,
  Tree,
  All,
  Rows,
  System,
  Row: agent.Row,
  Item: agent.Item,
  Toggle: agent.Toggle,
  Icon: agent.Icon,
  Avatar: agent.Avatar,
  Name: agent.Name,
  Role: agent.Role,
  Activity: agent.Activity,
  EventCount: agent.EventCount,
  Stop: agent.Stop,
}

export type { AgentState } from './agent'
export {
  useAgent,
  useAgents,
  type AgentItem,
  type AgentsValue,
  type AgentValue,
  type SystemAgents,
} from './context'
export type { AgentRowProps, AgentsRowsProps } from './list'
