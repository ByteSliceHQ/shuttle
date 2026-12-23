import { useMutation } from '@tanstack/react-query'
import { Bot } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

import {
  answerBrowserQuery,
  browserQuerySchema,
  browserTargetSchema,
  type BrowserAnswer,
  type QuiltConnection,
  type Where,
} from '@shuttle/quilt'
import { useLiveFold, useRunStore } from '@swirls/looms/react'

import { useApi } from '../../shuttle'
import type { MarksChange, PreviewSend } from '../preview/preview-context'
import { QuiltTool, QuiltView, useQuiltState, type SendLabels } from '../preview/quilt-view'
import { browserRequests, browserRequestTtlMs, type BrowserRequest } from './browser-requests'

/** A server's page on a preview origin, or a workspace file in a sandboxed frame. */
export type QuiltPage =
  | { readonly kind: 'url'; readonly src: string; readonly port: number | null }
  | { readonly kind: 'file'; readonly doc: string; readonly file: string }

interface QuiltProps {
  runId: string
  page: QuiltPage
  /** The page's width in CSS pixels; 0 fills the pane. */
  width: number
  canUpload: boolean
  /** Takes what the person marked. Left out, the page can be marked and nothing can be sent. */
  send?: PreviewSend
  /** Told the marks on the page as they change. */
  onMarks?: MarksChange
  onError: () => void
  onMarking?: (marking: boolean) => void
  /** The browser's own controls, when it has no address bar to hold them. */
  controls?: ReactNode
  /** The place on its address bar for what the page's own bar would hold. See `QuiltView`. */
  slot?: HTMLElement | null
}

const draftLabels: SendLabels = {
  send: 'Add to draft',
  done: 'Added',
  preview: 'Preview draft',
  review: 'Check for private data before adding.',
  failed: 'Check that the message box is editable and has room for the attachment.',
  unavailable: 'There is no message box here to add to.',
}

const agentsKey = 'shuttle.quilt.agents'

/** Whether agents may inspect previews. A person turns it off for every preview at once. */
function readAgentsAllowed(): boolean {
  try {
    return localStorage.getItem(agentsKey) !== 'off'
  } catch {
    return true
  }
}

function writeAgentsAllowed(allowed: boolean) {
  try {
    localStorage.setItem(agentsKey, allowed ? 'on' : 'off')
  } catch {
    // Private mode: the choice lasts as long as the tab.
  }
}

/** The largest screenshot an answer carries, as base64. */
const maxImageChars = 3_000_000

async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''

  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  }

  return btoa(binary)
}

/** What an agent asked, checked: the question came from the agent, through the run, unchecked. */
function readRequest(request: BrowserRequest) {
  let raw: unknown

  try {
    raw = JSON.parse(request.query)
  } catch {
    return { ok: false, error: 'The question was not JSON.' } as const
  }

  const query = browserQuerySchema.safeParse(raw)

  if (!query.success) {
    return {
      ok: false,
      error:
        'The question was not understood: ' +
        query.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; '),
    } as const
  }

  const target = browserTargetSchema.safeParse(raw)

  return {
    ok: true,
    query: query.data,
    port: target.success ? target.data.port : undefined,
  } as const
}

/**
 * The Browser artifact's page: Quilt's frame, and the session's agents asking it questions
 * through `inspect_browser`.
 */
export function QuiltFrame({
  runId,
  page,
  width,
  send,
  onMarks,
  canUpload,
  onError,
  onMarking,
  controls,
  slot,
}: QuiltProps) {
  // Kept across the page's reconnects, so a question is answered once by this frame.
  const [answered] = useState(() => new Set<string>())
  const port = page.kind === 'url' ? page.port : null

  const where: Where =
    page.kind === 'url'
      ? { port: page.port ?? undefined, host: new URL(page.src).host }
      : { file: page.file }

  return (
    <QuiltView
      page={page.kind === 'url' ? { kind: 'url', src: page.src, bridged: port !== null } : page}
      where={where}
      width={width}
      canUpload={canUpload}
      onSend={send}
      onMarks={onMarks}
      labels={draftLabels}
      idle={
        page.kind === 'file'
          ? 'Starting the page…'
          : port === null
            ? 'Browse only · Open a sandbox port to annotate it.'
            : 'Browse only · Quilt tools require a connected preview.'
      }
      title="Browser preview"
      onError={onError}
      onMarking={onMarking}
      controls={controls}
      slot={slot}
      tools={<AgentAccess runId={runId} port={port} where={where} answered={answered} />}
    />
  )
}

/** Answers the run's agents while the page is connected, and lets the person turn that off. */
function AgentAccess({
  runId,
  port,
  where,
  answered,
}: {
  runId: string
  port: number | null
  where: Where
  answered: Set<string>
}) {
  const { connection, marks, marking } = useQuiltState()
  const api = useApi()
  const [agentsAllowed, setAgentsAllowed] = useState(readAgentsAllowed)
  const [agentRead, setAgentRead] = useState<string | null>(null)
  const requests = useLiveFold(useRunStore(runId), browserRequests)
  const answer = useMutation(api.sandbox.browserAnswer.mutationOptions())

  useEffect(() => {
    if (agentRead !== null) {
      const timer = setTimeout(() => setAgentRead(null), 5000)
      return () => clearTimeout(timer)
    }
  }, [agentRead])

  /** Answers one question, and says what the agent read when it read the page. */
  async function respond(page: QuiltConnection, request: BrowserRequest): Promise<string | null> {
    const asked = readRequest(request)
    let reply: BrowserAnswer
    let read: string | null = null

    if (!agentsAllowed) {
      reply = {
        text: 'The person has turned off agent access to their browser preview. Ask them what they see instead.',
        failed: true,
      }
    } else if (!asked.ok) {
      reply = { text: asked.error, failed: true }
    } else {
      // A page on the port the agent named answers first. This one answers a moment later.
      if (asked.port !== undefined && asked.port !== port) {
        await new Promise((resolve) => setTimeout(resolve, 1500))
      }

      reply = await answerBrowserQuery(page, asked.query, marks, where)

      if (asked.port !== undefined && port !== null && asked.port !== port) {
        reply = {
          ...reply,
          text: `This page is on port ${port}, not ${asked.port}.\n${reply.text}`,
        }
      }

      if (reply.failed !== true) {
        read = asked.query.what === 'marks' ? 'your marks' : asked.query.what
      }
    }

    const image = reply.image === undefined ? undefined : await base64Of(reply.image)
    const fits = image === undefined || image.length <= maxImageChars

    answer.mutate({
      id: runId,
      runKey: request.runKey,
      requestId: request.requestId,
      text: fits
        ? reply.text
        : reply.text + ' The screenshot was too large to send: ask for an element.',
      image: fits ? image : undefined,
      failed: reply.failed,
    })

    return read
  }

  // An agent's question arrives live from the run. This page answers it while it is connected,
  // and the agent hears whichever browser answers first.
  useEffect(() => {
    for (const request of requests) {
      if (answered.has(request.requestId) || Date.now() - request.at > browserRequestTtlMs) {
        continue
      }

      answered.add(request.requestId)

      void respond(connection, request).then((read) => {
        if (read !== null) {
          setAgentRead(read)
        }
      })
    }
  })

  function allowAgents() {
    writeAgentsAllowed(!agentsAllowed)
    setAgentsAllowed(!agentsAllowed)
  }

  return (
    <>
      {/* With the other tools, and always once it is off, so nobody forgets that they did it. */}
      {marking || !agentsAllowed ? (
        <>
          <div className="bg-border mx-1 h-4 w-px" />
          <QuiltTool
            label={
              agentsAllowed
                ? 'Agents can inspect this page. Turn off'
                : 'Agents cannot inspect this page. Turn on'
            }
            icon={Bot}
            active={agentsAllowed}
            action={allowAgents}
          />
        </>
      ) : null}
      <span role="status" className="text-muted-foreground ml-1 truncate text-[11px]">
        {agentRead === null ? '' : `An agent read ${agentRead}`}
      </span>
    </>
  )
}
