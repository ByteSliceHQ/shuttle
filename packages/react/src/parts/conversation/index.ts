/**
 * The conversation as parts. `Conversation.Root` holds it, `Conversation.Rows` lists it with what
 * a host gives it for each kind of row, and `Message` is what a message is made of. See
 * `docs/parts.md`.
 */
import { Latest, Rows } from './list'
import * as message from './message'
import { Root } from './root'

export const Conversation = { Root, Rows, Latest }

export const Message = {
  Root: message.Root,
  Author: message.Author,
  Time: message.Time,
  Copy: message.Copy,
  Text: message.Text,
  Attachments: message.Attachments,
  Unread: message.Unread,
  Edit: message.Edit,
  Withdraw: message.Withdraw,
  Recipients: message.Recipients,
  Replies: message.Replies,
  Thinking: message.Thinking,
  Links: message.Links,
}

export { useConversation, type ConversationFolds, type ConversationValue } from './context'
export type { ConversationRowsProps } from './list'
export type { MessageState } from './message'
export {
  questionKind,
  usePullReview,
  useQuestionAnswer,
  type PullReview,
  type PullReviewDecision,
  type QuestionAnswer,
} from './questions'
export type {
  AgentMessage,
  ConversationItems,
  ConversationRowProps,
  ConversationRows,
  MessageItem,
  PersonMessage,
  WritingMessage,
} from './rows'
export { useThought, type Thinking } from './thinking'
export {
  useMessage,
  useMessageWait,
  type MessageAttachment,
  type MessageLink,
  type MessageRecipient,
  type MessageValue,
  type MessageWait,
} from './use-message'
export { toolDetail, useThreadActivity, useToolActivity, type ToolActivity } from './work'
