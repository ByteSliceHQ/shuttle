import type { ReactNode } from 'react'

import {
  Ask,
  questionKind,
  Message,
  Shuttle,
  toolDetail,
  useConversation,
  useMessage,
  useThought,
  useThreadActivity,
  useToolActivity,
  type AgentWork,
  type ConversationRowProps,
  type ConversationRows,
  type Thinking,
} from '@shuttle/react'
import { Markdown, shortDuration, statusLabel } from '@shuttle/react/ui'

/** An entry: whose it is in the margin, and what it says beside it. */
function Entry({ who, children }: { who?: ReactNode; children: ReactNode }) {
  return (
    <div className="nb-entry">
      <div>{who}</div>
      <div>{children}</div>
    </div>
  )
}

/** The name of whoever did something, once for all they did in a row. */
function Name({ threadId, work }: { threadId: string; work?: AgentWork }) {
  const agent = useConversation().identity(threadId, work)

  return <span className="nb-who">{agent?.label ?? 'Agent'}</span>
}

/** Who said it, unless what is above it was theirs too, and when. */
function Signature({ named = true }: { named?: boolean }) {
  return (
    <div>
      {named ? <Message.Author className="nb-who" /> : null}
      <Message.Time className="nb-when" />
    </div>
  )
}

function Asked({ item, className }: ConversationRowProps<'user'>) {
  return (
    <Message.Root item={item} className={className}>
      <div className="nb-entry nb-asked">
        <Signature />
        <div>
          <Message.Text className="nb-words" />
          <Message.Attachments className="nb-aside">
            {({ asset, url }) => (
              <a href={url} className="nb-word">
                {asset.name}
              </a>
            )}
          </Message.Attachments>
          <Message.Unread className="nb-aside">
            Nobody has read this yet: <Message.Edit>change it</Message.Edit> or{' '}
            <Message.Withdraw>take it back</Message.Withdraw>.
          </Message.Unread>
        </div>
      </div>
      <Message.Replies />
    </Message.Root>
  )
}

function Answered({ item, first, className }: ConversationRowProps<'agent'>) {
  return (
    <Message.Root item={item} className={['nb-entry', className].filter(Boolean).join(' ')}>
      <Signature named={first} />
      <div>
        <Message.Thinking className="nb-aside">
          {(thinking) => <Thought thinking={thinking} />}
        </Message.Thinking>
        <Message.Text render={<Said />} />
        <Message.Links className="nb-aside">
          {({ target, open }) => (
            <button type="button" onClick={open}>
              {'port' in target ? `See the page on port ${target.port}` : `See ${target.file}`}
            </button>
          )}
        </Message.Links>
      </div>
    </Message.Root>
  )
}

function Said() {
  const { item, writing } = useMessage()

  return <Markdown text={item.text} streaming={writing} className="nb-words" />
}

/** What an agent thought, a sentence saying that it did until the reader asks what. */
function Thought({ thinking }: { thinking: Thinking }) {
  const { active, durationMs, open, setOpen, text } = thinking

  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {active
          ? 'Thinking'
          : durationMs === undefined
            ? 'Thought about it'
            : `Thought about it for ${shortDuration(durationMs)}`}
      </button>
      {open ? <Markdown text={text} streaming={active} /> : null}
    </>
  )
}

function OnlyThought({ item, first }: ConversationRowProps<'thought'>) {
  const thinking = useThought(item.threadId, item)

  return thinking === null ? null : (
    <Entry who={first ? <Name threadId={item.threadId} work={item} /> : null}>
      <div className="nb-aside">
        <Thought thinking={thinking} />
      </div>
    </Entry>
  )
}

/** What was done, in a sentence, and each step of it numbered under that. */
function Done({ item, first }: ConversationRowProps<'tools'>) {
  const { folds, inspect, open } = useConversation()
  const { summary, running, failed, durationMs, changed } = useToolActivity(item)
  const shown = folds.isOpen(item.id)

  return (
    <Entry who={first ? <Name threadId={item.threadId} work={item} /> : null}>
      <div className="nb-aside">
        <button type="button" aria-expanded={shown} onClick={() => folds.setOpen(item.id, !shown)}>
          {summary}
          {running === undefined ? '' : ` ${toolDetail(running)}`}
        </button>
        {durationMs === undefined ? '' : ` in ${shortDuration(durationMs)}`}
        {failed > 0 ? <span className="nb-failed">, {failed} of them failed</span> : null}
        {changed.length > 0 ? (
          <>
            {'. '}
            <button type="button" onClick={() => open('files')}>
              {changed.length === 1
                ? 'See what changed'
                : `See the ${changed.length} files changed`}
            </button>
          </>
        ) : null}
        {shown ? (
          <ol className="nb-steps">
            {item.calls.map((call) => (
              <li
                key={call.toolCallId}
                className={call.status === 'error' ? 'nb-failed' : undefined}
              >
                <button type="button" onClick={() => inspect(item.threadId, call.seq)}>
                  {call.name}
                </button>
                <span>{call.error ?? toolDetail(call)}</span>
              </li>
            ))}
          </ol>
        ) : null}
      </div>
    </Entry>
  )
}

function HandedOn({ item }: ConversationRowProps<'delegation'>) {
  const { openThread } = useConversation()
  const doing = useThreadActivity(item.threadId)

  return (
    <Entry who={<Name threadId={item.threadId} />}>
      <button type="button" onClick={() => openThread(item.threadId)}>
        Took {item.toolCalls} {item.toolCalls === 1 ? 'step' : 'steps'} of its own
      </button>
      <span className="nb-aside">
        {doing === 'idle' || doing === 'completed' ? '' : `, ${statusLabel(doing).toLowerCase()}`}
      </span>
      {item.lastText === undefined ? null : (
        <p className="nb-aside line-clamp-2">{item.lastText}</p>
      )}
    </Entry>
  )
}

function Remark({ item }: ConversationRowProps<'notice'>) {
  const { identity, withNames } = useConversation()
  const who = item.threadId === undefined ? undefined : identity(item.threadId)

  return (
    <p className={item.tone === 'error' ? 'nb-notice nb-failed' : 'nb-notice'}>
      {who === undefined ? '' : `${who.label}: `}
      {withNames(item.text)}
    </p>
  )
}

/**
 * A question, answered in the margin of the page: what may be chosen is in a line, to underline.
 * What asks for leave is a form to fill in, so that is Shuttle's own card.
 */
function Question({ item }: ConversationRowProps<'question'>) {
  return (
    <Entry who={<Name threadId={item.threadId} work={item} />}>
      {questionKind(item) === 'ask' ? (
        <Ask.Root item={item} className="nb-question">
          <Ask.Text render={<p />} />
          <Ask.Form>
            <Ask.Questions>
              {({ text }) => (
                <Ask.Question>
                  <legend>{text}</legend>
                  <Ask.Options className="nb-choices" />
                  <Ask.Other placeholder="or in your own words" />
                </Ask.Question>
              )}
            </Ask.Questions>
            <p className="nb-contents">
              <Ask.Submit>Answer</Ask.Submit>
              <Ask.Defer>You decide</Ask.Defer>
              <Ask.Error />
            </p>
          </Ask.Form>
          <Ask.Answered className="nb-answered" />
        </Ask.Root>
      ) : (
        <Shuttle.QuestionCard item={item} />
      )}
    </Entry>
  )
}

/** Between being asked and the first word or step. */
export function AtWork({ threadId }: { threadId: string | null }) {
  const label = useConversation().identity(threadId ?? '')?.label

  return (
    <p role="status" className="nb-notice">
      {label === undefined ? 'Starting…' : `${label} is thinking it over…`}
    </p>
  )
}

/**
 * Every kind of row as the notebook writes it. The two it has no opinion on are Shuttle's, which is
 * how a page starts: with all of them, replacing one at a time.
 */
export const entries: ConversationRows = {
  ...Shuttle.rows,
  user: Asked,
  agent: Answered,
  thought: OnlyThought,
  tools: Done,
  delegation: HandedOn,
  notice: Remark,
  question: Question,
}
