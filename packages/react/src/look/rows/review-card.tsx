import { GitPullRequest } from 'lucide-react'
import { useState } from 'react'

import {
  AgentAvatar,
  useConversation,
  usePullReview,
  type ConversationRowProps,
  type PullReview,
} from '../../public'
import { Button, clockTime, cn, Textarea } from '../../ui'

/** A review an agent drafted, to be changed and submitted or discarded. */
export function ReviewCard({ item, className }: ConversationRowProps<'question'>) {
  const { readOnly, identity } = useConversation()
  const { drafts, submit, discard, pending, error } = usePullReview(item)

  const [summary, setSummary] = useState(() => {
    const stripped = item.title.replace(/^Submit pull request review\?\s*/i, '')

    return stripped === '' ? item.title : stripped
  })

  const [verdict, setVerdict] = useState<PullReview['verdict']>('comment')

  const [enabled, setEnabled] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(drafts.map((comment) => [comment.commentId, true])),
  )

  return (
    <div className={cn('flex gap-3', className)}>
      <AgentAvatar identity={identity(item.threadId)} threadId={item.threadId} />
      <div
        className={cn(
          'min-w-0 flex-1 rounded-xl border p-3',
          item.decision ? 'bg-card/40' : 'border-brand/30 bg-brand/6',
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
          {item.decision ? null : (
            <span className="text-brand ml-auto shrink-0">Needs approval</span>
          )}
        </div>
        {item.decision ? (
          <p className="text-muted-foreground mt-2 text-xs">
            {item.decision.answer ?? 'Discarded'}
          </p>
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            <Textarea
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              disabled={readOnly || pending}
              className="min-h-20 resize-none text-[13px]"
            />
            {drafts.length > 0 ? (
              <ul className="flex flex-col gap-1.5">
                {drafts.map((comment) => (
                  <li
                    key={comment.commentId}
                    className="bg-background/60 flex items-start gap-2 rounded-md border px-2 py-1.5 text-[11px]"
                  >
                    <input
                      type="checkbox"
                      checked={enabled[comment.commentId] !== false}
                      disabled={readOnly || pending}
                      onChange={(event) =>
                        setEnabled((prev) => ({
                          ...prev,
                          [comment.commentId]: event.target.checked,
                        }))
                      }
                      className="mt-0.5 size-3"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-muted-foreground font-mono">
                        {comment.path}:{comment.line} · {comment.severity}
                      </p>
                      <p className="text-foreground/90 mt-0.5 whitespace-pre-wrap">
                        {comment.body}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {(['comment', 'approve', 'request_changes'] as const).map((option) => (
                <Button
                  key={option}
                  type="button"
                  size="sm"
                  variant={verdict === option ? 'brand' : 'outline'}
                  disabled={readOnly || pending}
                  onClick={() => setVerdict(option)}
                >
                  {option === 'request_changes'
                    ? 'Request changes'
                    : option === 'approve'
                      ? 'Approve'
                      : 'Comment'}
                </Button>
              ))}
            </div>
            <div className="flex items-center justify-end gap-2">
              {error !== undefined && error !== '' ? (
                <span className="text-status-failed mr-auto text-xs">{error}</span>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={readOnly || pending}
                onClick={discard}
              >
                Discard
              </Button>
              <Button
                type="button"
                variant="brand"
                size="sm"
                disabled={readOnly || pending}
                onClick={() =>
                  submit({
                    summary,
                    verdict,
                    comments: drafts.filter((comment) => enabled[comment.commentId] !== false),
                  })
                }
              >
                Submit review
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
