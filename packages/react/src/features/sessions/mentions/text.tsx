import { FileText, MessagesSquare } from 'lucide-react'

import { cn } from '../../../lib/cn'
import { Link } from '../../../shuttle'
import { splitMentions, type MentionReference } from './tokens'

const MENTION =
  'bg-brand/15 text-foreground hover:bg-brand/25 focus-visible:ring-ring/50 ease-snappy inline rounded-[4px] px-1 py-px font-medium transition-colors duration-150 outline-none focus-visible:ring-[3px] [box-decoration-break:clone]'

/**
 * A person's message with what it points at with `@` marked. A file opens in the artifacts pane,
 * where the session has one to open it in; a session is a link to it. `data-mention` says which.
 */
export function MentionText({
  text,
  references,
  onOpenFile,
  bare = false,
}: {
  text: string
  references: readonly MentionReference[] | undefined
  /** Opens a file of the session's worktree. Absent where nothing can show one. */
  onOpenFile?: (path: string) => void
  /** Leaves out the icons and Shuttle's styles, for a host that marks mentions its own way. */
  bare?: boolean
}) {
  const spans = splitMentions(text, references ?? [])
  const className = bare ? undefined : MENTION

  const fileIcon = bare ? null : (
    <FileText className="mr-1 inline size-3 -translate-y-px opacity-70" />
  )

  // Where a run starts in the text keys it: the same mention can appear twice.
  return spans.map((span) => {
    const key = span.start
    const { reference } = span

    if (reference === undefined) {
      return span.text
    }

    if (reference.kind === 'session') {
      return (
        <Link
          key={key}
          to={{ page: 'session', sessionId: reference.sessionId }}
          title={`Open the session “${reference.title}”`}
          className={className}
          data-mention="session"
        >
          {bare ? null : (
            <MessagesSquare className="mr-1 inline size-3 -translate-y-px opacity-70" />
          )}
          {span.text.slice(1)}
        </Link>
      )
    }

    if (onOpenFile === undefined) {
      return (
        <span
          key={key}
          className={bare ? undefined : cn(MENTION, 'hover:bg-brand/15')}
          data-mention="file"
        >
          {fileIcon}
          {span.text.slice(1)}
        </span>
      )
    }

    return (
      <button
        key={key}
        type="button"
        onClick={() => onOpenFile(reference.path)}
        title={`Open ${reference.path}`}
        className={bare ? undefined : cn(MENTION, 'cursor-pointer text-left')}
        data-mention="file"
      >
        {fileIcon}
        {span.text.slice(1)}
      </button>
    )
  })
}
