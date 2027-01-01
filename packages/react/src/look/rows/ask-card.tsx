import { CornerDownRight, LoaderCircle, MessageCircleQuestion } from 'lucide-react'

import {
  Ask,
  unansweredText,
  useAskState,
  useConversation,
  useThought,
  type AskedQuestion,
  type ConversationRowProps,
} from '../../public'
import { Button, clockTime, cn, Input, Textarea } from '../../ui'
import { ThinkingTrace } from './thinking'

/** A question an agent asks, with the means to answer it, and then what was answered. */
export function AskCard({
  item,
  className,
}: Pick<ConversationRowProps<'question'>, 'item' | 'className'>) {
  const { identity, inspect } = useConversation()
  const thinking = useThought(item.threadId, item.thought)
  const several = item.asks !== undefined && item.asks.questions.length > 1

  return (
    <Ask.Root
      item={item}
      className={cn(
        'min-w-0 flex-1 rounded-xl border p-3',
        item.decision ? 'bg-card/40' : 'bg-brand/6 border-brand/30',
        className,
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
          {identity(item.threadId, item)?.label ?? 'Agent'} asks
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
      <Ask.Text
        render={<p />}
        className="text-foreground/95 mt-1.5 text-[13.5px] leading-relaxed whitespace-pre-wrap"
      />
      <Ask.Answered className="text-muted-foreground mt-2.5 flex items-start gap-1.5 border-t pt-2.5 text-xs">
        {(answer) => (
          <>
            <CornerDownRight className="mt-0.5 size-3 shrink-0" />
            {answer === null ? (
              <span className="italic">{unansweredText(item.decision)}</span>
            ) : (
              <span className="text-foreground/90 whitespace-pre-wrap">{answer}</span>
            )}
          </>
        )}
      </Ask.Answered>
      {item.asks === undefined ? (
        <Ask.Form className="mt-3 flex flex-col gap-2">
          <Ask.Questions>
            {() => (
              <Ask.Other
                render={<Textarea />}
                placeholder="Type your answer…"
                className="max-h-40 min-h-10 resize-none"
              />
            )}
          </Ask.Questions>
          <Decide />
        </Ask.Form>
      ) : (
        <Ask.Form className="mt-3 flex flex-col gap-3">
          <Ask.Questions>
            {(question) => <Choose question={question} several={several} />}
          </Ask.Questions>
          <Decide />
        </Ask.Form>
      )}
    </Ask.Root>
  )
}

/** One question's options, with room under them for an answer in the person's own words. */
function Choose({ question, several }: { question: AskedQuestion; several: boolean }) {
  return (
    <Ask.Question className="flex min-w-0 flex-col gap-1.5">
      <legend className="contents">
        <Ask.Header className="text-muted-foreground text-[10.5px] font-medium tracking-wide uppercase">
          {question.header}
          {question.multiple ? ' · choose any' : null}
        </Ask.Header>
        {several ? (
          <Ask.Text className="text-foreground/95 block text-[13px] leading-relaxed" />
        ) : null}
      </legend>
      <Ask.Options className="grid grid-cols-1 gap-1.5 outline-none sm:grid-cols-2">
        {(option) => (
          <Ask.Option
            option={option}
            className="border-input hover:bg-accent/60 data-[state=on]:border-brand/60 data-[state=on]:bg-brand/10 flex min-w-0 flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors outline-none disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="text-foreground/95 text-[13px] font-medium">{option.label}</span>
            {option.description === '' ? null : (
              <span className="text-muted-foreground text-xs leading-snug">
                {option.description}
              </span>
            )}
          </Ask.Option>
        )}
      </Ask.Options>
      <Ask.Other render={<Input />} className="h-8" />
    </Ask.Question>
  )
}

function Decide() {
  const { pending } = useAskState()

  return (
    <div className="flex items-center justify-end gap-2">
      <Ask.Error className="text-status-failed mr-auto text-xs" />
      <Ask.Defer render={<Button variant="ghost" size="sm" />}>
        {pending === 'defer' ? <LoaderCircle className="animate-spin" /> : null}
        Use your judgment
      </Ask.Defer>
      <Ask.Submit render={<Button variant="brand" size="sm" />}>
        {pending === 'answer' ? <LoaderCircle className="animate-spin" /> : null}
        Answer
      </Ask.Submit>
    </div>
  )
}
