import type { ConversationRows } from '../../public'
import { AgentMessage } from './agent-message'
import { DelegationCard } from './delegation'
import { SharedMedia } from './media'
import { Notice } from './notice'
import { Question } from './question'
import { HelperReport } from './report'
import { Thought } from './thought'
import { Tools } from './tools'
import { UserMessage } from './user-message'

/** Every kind of row as Shuttle draws it. */
export const rows: ConversationRows = {
  user: UserMessage,
  agent: AgentMessage,
  thought: Thought,
  tools: Tools,
  question: Question,
  report: HelperReport,
  media: SharedMedia,
  notice: Notice,
  delegation: DelegationCard,
}
