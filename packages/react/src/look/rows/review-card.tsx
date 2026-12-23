import { GitPullRequest } from 'lucide-react'

import {
  PullReview,
  usePullReviewState,
  type ConversationRowProps,
  type ReviewVerdict,
} from '../../public'
import { Button, clockTime, cn, Textarea } from '../../ui'

/** A review an agent drafted, to be changed and submitted or discarded. */
export function ReviewCard({
  item,
  className,
}: Pick<ConversationRowProps<'question'>, 'item' | 'className'>) {
  return (
    <PullReview.Root
      item={item}
      className={cn(
        'min-w-0 flex-1 rounded-xl border p-3',
        item.decision ? 'bg-card/40' : 'border-brand/30 bg-brand/6',
        className,
      )}
    >
      <div className="text-muted-foreground flex items-center gap-2 text-[11px]">
        <GitPullRequest
          className={cn('size-3.5 shrink-0', item.decision ? undefined : 'text-brand')}
        />
        <span className="text-foreground/90 font-medium">Submit review</span>
        <span className="message-time shrink-0 whitespace-nowrap tabular-nums">
          {clockTime(item.ts)}
        </span>
        {item.decision ? null : <span className="text-brand ml-auto shrink-0">Needs approval</span>}
      </div>
      <PullReview.Outcome className="text-muted-foreground mt-2 text-xs" />
      <PullReview.Draft className="mt-3 flex flex-col gap-2">
        <PullReview.Summary render={<Textarea />} className="min-h-20 resize-none text-[13px]" />
        <PullReview.Comments className="flex flex-col gap-1.5">
          {(comment) => (
            <li className="bg-background/60 flex items-start gap-2 rounded-md border px-2 py-1.5 text-[11px]">
              <PullReview.Keep comment={comment} className="mt-0.5 size-3" />
              <div className="min-w-0 flex-1">
                <p className="text-muted-foreground font-mono">
                  {comment.path}:{comment.line} · {comment.severity}
                </p>
                <p className="text-foreground/90 mt-0.5 whitespace-pre-wrap">{comment.body}</p>
              </div>
            </li>
          )}
        </PullReview.Comments>
        <PullReview.Verdicts className="flex flex-wrap gap-2">
          <Verdict value="comment" />
          <Verdict value="approve" />
          <Verdict value="request_changes" />
        </PullReview.Verdicts>
        <div className="flex items-center justify-end gap-2">
          <PullReview.Error className="text-status-failed mr-auto text-xs" />
          <PullReview.Discard render={<Button variant="ghost" size="sm" />} />
          <PullReview.Submit render={<Button variant="brand" size="sm" />} />
        </div>
      </PullReview.Draft>
    </PullReview.Root>
  )
}

function Verdict({ value }: { value: ReviewVerdict }) {
  const { verdict } = usePullReviewState()

  return (
    <PullReview.Verdict
      value={value}
      render={<Button size="sm" variant={verdict === value ? 'brand' : 'outline'} />}
    />
  )
}
