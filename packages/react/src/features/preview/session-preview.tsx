import { useMutation, useQuery } from '@tanstack/react-query'
import { ExternalLink, RotateCw } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Button } from '../../components/ui/button'
import { EmptyState } from '../../components/ui/panel'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select'
import { TooltipProvider } from '../../components/ui/tooltip'
import { capabilitiesQuery, useApi, useShuttleHost } from '../../shuttle'
import { previewUrl } from '../artifacts/sandbox'
import { uploadAsset } from '../sessions/media'
import {
  previewAddress,
  previewName,
  samePreview,
  useRunProgress,
  type PreviewTarget,
} from '../sessions/session-progress'
import { PreviewFrame, type PreviewFrameHandle, type PreviewSource } from './preview-frame'

export interface SessionPreviewProps {
  /** The session's run. */
  readonly id: string
  /**
   * The page to show: one of the session's sandbox ports, or an HTML file in its worktree named
   * `<repository>/<path>`. Left out, it is the page the session's agents opened last, and it
   * follows them when they open another, unless the person has picked one of the others.
   */
  readonly target?: PreviewTarget
  /** Told which of the session's pages the person picked. */
  readonly onTargetChange?: (target: PreviewTarget) => void
  /**
   * Shows the page without the means to comment on it, for a page that watches a session
   * someone else is driving.
   */
  readonly readOnly?: boolean
  /** What to show while the session has opened no page. Shuttle's own words, unless given. */
  readonly empty?: ReactNode
  readonly className?: string
}

/** How often a file's page is read again while the session is working. */
const WORKING_REREAD_MS = 4_000

/** What there is to show: a page, or a line saying why there is none. */
type Shown =
  | { readonly kind: 'page'; readonly source: PreviewSource }
  | { readonly kind: 'note'; readonly text: string }

function note(text: string): Shown {
  return { kind: 'note', text }
}

/** A comment on a page, as it is sent to a session: its words and, when there is one, its screenshot. */
export interface PreviewComment {
  readonly text: string
  readonly image: File | undefined
}

/**
 * A comment that did not reach its session, kept so it can be sent again. It names the session
 * it was made on, which is the only one it is ever sent to.
 */
export interface UnsentComment extends PreviewComment {
  readonly id: string
  readonly reason: string
}

/** How a comment reaches a session: its screenshot is uploaded, then the message is sent. */
export interface CommentDelivery {
  /** Uploads a screenshot to the session and answers with the id it is attached by. */
  readonly upload: (id: string, image: File) => Promise<string>
  readonly say: (message: {
    readonly id: string
    readonly messageId: string
    readonly text: string
    readonly attachments: string[]
  }) => Promise<void>
}

/**
 * Sends a comment to the session `id` as a message, its screenshot uploaded first. Null once it
 * is sent; otherwise the comment as it is kept, bound to that session.
 */
export async function sendComment(
  via: CommentDelivery,
  id: string,
  comment: PreviewComment,
): Promise<UnsentComment | null> {
  try {
    const attachments = comment.image === undefined ? [] : [await via.upload(id, comment.image)]

    await via.say({ id, messageId: crypto.randomUUID(), text: comment.text, attachments })

    return null
  } catch (cause) {
    return {
      id,
      text: comment.text,
      image: comment.image,
      reason: cause instanceof Error ? cause.message : 'The session could not be reached.',
    }
  }
}

/**
 * The unsent comment a view of the session `id` offers to send again: one made on another
 * session is not this one's, and is neither shown nor sent here.
 */
export function unsentFor(unsent: UnsentComment | null, id: string): UnsentComment | null {
  return unsent !== null && unsent.id === id ? unsent : null
}

/**
 * What a session's agents have opened for a person to look at, as a page with Quilt's tools over
 * it: a server in the session's sandbox, or an HTML file from its worktree, which needs no
 * server. It follows the session live, so a page an agent opens appears as it is opened and a
 * file is read again as the session works. A comment made on the page goes to the session as a
 * message, with its screenshot attached.
 *
 * It needs only `<Shuttle.Provider>` above it: no `<Shuttle.Session>`, so a page that is not a
 * session view can show a session's preview beside something of its own.
 */
export function SessionPreview({
  id,
  target,
  onTargetChange,
  readOnly = false,
  empty,
  className,
}: SessionPreviewProps) {
  const host = useShuttleHost()
  const api = useApi()
  const progress = useRunProgress(id)
  const { data: capabilities } = useQuery(capabilitiesQuery(host))
  const frame = useRef<PreviewFrameHandle>(null)
  const [picked, setPicked] = useState<PreviewTarget | undefined>()
  const [followed, setFollowed] = useState<number | undefined>()
  const [kept, setKept] = useState<UnsentComment | null>(null)
  // A comment that failed on another session stays that session's: the view may be given a
  // different `id` while it is shown, and the comment is never sent to the session it now shows.
  const unsent = unsentFor(kept, id)

  const opened = progress.previews
  const latest = opened.at(-1)

  // A page the agents have just opened is what there is to look at now.
  if (latest?.seq !== followed) {
    setFollowed(latest?.seq)
    setPicked(undefined)
  }

  const shown = target ?? picked ?? latest?.target
  const port = shown !== undefined && 'port' in shown ? shown : undefined
  const file = shown !== undefined && 'file' in shown ? shown.file : undefined
  const serves = capabilities?.previews ?? true

  // Where this session's sandbox answers previews. It does not change, so it is asked once.
  const address = useQuery({
    ...api.sandbox.preview.queryOptions({ input: { id }, staleTime: Infinity }),
    enabled: port !== undefined && serves,
  })

  const source = useQuery({
    ...api.sandbox.file.queryOptions({ input: { id, path: file ?? '' } }),
    enabled: file !== undefined,
    // While the session works, the file is whatever its agents last wrote.
    refetchInterval: progress.activity === 'working' ? WORKING_REREAD_MS : false,
  })

  const refetchFile = source.refetch
  const read = useRef(progress)

  // The file is read again whenever the session's progress changes: an agent that opens the
  // page again, moves its plan along or finishes its turn may have rewritten it.
  useEffect(() => {
    if (read.current === progress) {
      return
    }

    read.current = progress

    if (file !== undefined) {
      void refetchFile()
    }
  }, [progress, file, refetchFile])

  const say = useMutation(api.sessions.say.mutationOptions())
  const sayTo = say.mutateAsync

  /** Sends a comment to the session it was made on, and keeps it when it does not get there. */
  async function deliver(to: string, comment: PreviewComment): Promise<void> {
    setKept(null)

    setKept(
      await sendComment(
        {
          upload: async (run, image) => (await uploadAsset(host, run, image)).id,
          say: async (message) => {
            await sayTo(message)
          },
        },
        to,
        comment,
      ),
    )
  }

  function send(text: string, image?: File): boolean {
    void deliver(id, { text, image })

    return true
  }

  function pick(next: string) {
    const found = opened.find((preview) => previewAddress(preview.target) === next)

    if (found !== undefined) {
      setPicked(found.target)
      onTargetChange?.(found.target)
    }
  }

  function reload() {
    if (file !== undefined) {
      void refetchFile()
    }

    frame.current?.reload()
  }

  if (shown === undefined) {
    return (
      <div className={className}>
        {empty ?? (
          <EmptyState title="Nothing to preview yet">
            A page appears here when one of the session's agents opens one.
          </EmptyState>
        )}
      </div>
    )
  }

  const html = source.data?.content
  const whole = html != null && source.data?.binary !== true && source.data?.truncated !== true

  const page: Shown =
    port !== undefined
      ? !serves || address.isError
        ? note("This session's sandbox does not serve ports.")
        : address.data === undefined
          ? note('')
          : {
              kind: 'page',
              source: {
                src:
                  previewUrl(port.port, address.data.label, address.data.host, host) +
                  (port.path ?? ''),
              },
            }
      : file === undefined
        ? note('')
        : whole
          ? { kind: 'page', source: { file: { name: file, html } } }
          : source.isPending
            ? note('Reading the file…')
            : source.error
              ? note(`Couldn’t read ${file}. ${source.error.message}`)
              : note('Only a complete text file within the workspace file size limit can be shown.')

  // Every page the session opened, and the one shown when the host named one outside them.
  const choices = opened.some((preview) => samePreview(preview.target, shown))
    ? opened.map((preview) => preview.target)
    : [...opened.map((preview) => preview.target), shown]

  const toolbar = (
    <>
      {choices.length > 1 ? (
        <Select value={previewAddress(shown)} onValueChange={pick}>
          <SelectTrigger aria-label="Page" className="max-w-56 font-mono text-[11px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={previewAddress(choice)} value={previewAddress(choice)}>
                {previewName(choice)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="text-muted-foreground min-w-0 truncate px-1 font-mono text-[11px]">
          {previewName(shown)}
        </span>
      )}
      <Button variant="ghost" size="icon-sm" onClick={reload} aria-label="Reload">
        <RotateCw />
      </Button>
      {page.kind === 'page' && page.source.src !== undefined ? (
        <Button variant="ghost" size="icon-sm" asChild aria-label="Open externally">
          <a href={page.source.src} target="_blank" rel="noreferrer">
            <ExternalLink />
          </a>
        </Button>
      ) : null}
      {unsent !== null ? (
        <span role="alert" className="text-destructive ml-1 flex min-w-0 items-center gap-1">
          <span className="truncate text-[11px]" title={unsent.reason}>
            Your comment was not sent. {unsent.reason}
          </span>
          <Button size="xs" variant="outline" onClick={() => void deliver(unsent.id, unsent)}>
            Send again
          </Button>
        </span>
      ) : null}
    </>
  )

  return (
    <TooltipProvider>
      {page.kind === 'note' ? (
        <div className={className}>
          <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">{toolbar}</div>
          <div
            className="text-muted-foreground m-auto max-w-xs p-4 text-center text-xs"
            role="status"
          >
            {page.text}
          </div>
        </div>
      ) : (
        <PreviewFrame
          ref={frame}
          {...page.source}
          onSend={readOnly ? undefined : send}
          toolbar={toolbar}
          title="Session preview"
          canAttach={capabilities?.modules.includes('assets') ?? true}
          className={className}
        />
      )}
    </TooltipProvider>
  )
}
