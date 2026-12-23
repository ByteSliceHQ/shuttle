import { CornerDownRight, LoaderCircle, MessageCircleQuestion } from 'lucide-react'
import { useState } from 'react'

import { askUserTextAnswers } from '@shuttle/api'

import {
  AgentAvatar,
  AskUserForm,
  useConversation,
  useQuestionAnswer,
  useThought,
  type ConversationRowProps,
} from '../../public'
import { Button, clockTime, cn, Textarea } from '../../ui'
import { ThinkingTrace } from './thinking'

/** A question an agent asks, with the means to answer it, and then what was answered. */
export function AskCard({ item, className }: ConversationRowProps<'question'>) {
  const { readOnly, identity, inspect, withNames } = useConversation()
  const { answer, defer, pending, error } = useQuestionAnswer(item)
  const thinking = useThought(item.threadId, item.thought)
  const agent = identity(item.threadId)
  const [draft, setDraft] = useState('')

  return (
    <div className={cn('flex gap-3', className)}>
      <AgentAvatar identity={agent} threadId={item.threadId} />
      <div
        className={cn(
          'min-w-0 flex-1 rounded-xl border p-3',
          item.decision ? 'bg-card/40' : 'bg-brand/6 border-brand/30',
        )}
      >
        <div className="text-muted-foreground flex items-center gap-2 text-[11px]">
          <MessageCircleQuestion
            className={cn('size-3.5 shrink-0', item.decision ? undefined : 'text-brand')}
          />
          <button
            type="button"
            onClick={() => inspect(item.threadId, item.seq)}
            className="text-foreground/90 hover:text-foreground shrink-0 font-medium whitespace-nowrap hover:underline"
          >
            {agent?.label ?? 'Agent'} asks
          </button>
          <span className="message-time shrink-0 whitespace-nowrap tabular-nums">
            {clockTime(item.ts)}
          </span>
          {item.decision ? null : (
            <span className="text-brand ml-auto shrink-0 whitespace-nowrap">Waiting on you</span>
          )}
        </div>
        {thinking !== null ? (
          <div className="mt-1 min-w-0">
            <ThinkingTrace thinking={thinking} />
          </div>
        ) : null}
        {item.asks !== undefined && item.asks.questions.length > 1 ? null : (
          <p className="text-foreground/95 mt-1.5 text-[13.5px] leading-relaxed whitespace-pre-wrap">
            {withNames(item.title)}
          </p>
        )}
        {item.decision ? (
          <p className="text-muted-foreground mt-2.5 flex items-start gap-1.5 border-t pt-2.5 text-xs">
            <CornerDownRight className="mt-0.5 size-3 shrink-0" />
            {item.decision.answer === null ? (
              <span className="italic">Left to the agent's judgment</span>
            ) : (
              <span className="text-foreground/90 whitespace-pre-wrap">{item.decision.answer}</span>
            )}
          </p>
        ) : item.asks !== undefined ? (
          <AskUserForm
            asks={item.asks}
            disabled={readOnly}
            pending={pending}
            error={error}
            onAnswer={answer}
            onDefer={defer}
          />
        ) : (
          <form
            className="mt-3 flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault()

              if (draft.trim() !== '') {
                answer(askUserTextAnswers([{ question: item.title }], draft.trim()))
              }
            }}
          >
            <Textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }
              }}
              placeholder="Type your answer…"
              disabled={readOnly || pending !== null}
              className="max-h-40 min-h-10 resize-none"
            />
            <div className="flex items-center justify-end gap-2">
              {error !== undefined && error !== '' ? (
                <span className="text-status-failed mr-auto text-xs">{error}</span>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={readOnly || pending !== null}
                onClick={defer}
              >
                {pending === 'defer' ? <LoaderCircle className="animate-spin" /> : null}
                Use your judgment
              </Button>
              <Button
                type="submit"
                variant="brand"
                size="sm"
                disabled={readOnly || pending !== null || draft.trim() === ''}
              >
                {pending === 'answer' ? <LoaderCircle className="animate-spin" /> : null}
                Answer
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
