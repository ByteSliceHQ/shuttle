import { skipToken, useQuery } from '@tanstack/react-query'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react'

import { mergeProps, useRender, type PartProps } from '../../parts/part'
import { capabilitiesQuery, useApi, useShuttleHost } from '../../shuttle'
import type { MarksChange, PreviewSend } from '../preview/preview-context'
import type { QuiltControl } from '../preview/quilt-tools'
import { previewAddress, previewName, useRunProgress } from '../sessions/session-progress'
import { allowAgents, useAgentsAllowed } from './agent-access'
import { resolveBrowserTarget, workspaceFileOf } from './sandbox'

/** How often a file's page is read again while the session is working. */
const WORKING_REREAD_MS = 4_000

/** How long it is said that an agent read the page. */
const AGENT_READ_MS = 5_000

/** What `Browser`'s parts know of the page, for a host that writes a part of its own. */
export interface BrowserValue {
  /** What is shown, as it was opened: a port, an address or `file:` and a path. Blank for nothing. */
  readonly target: string
  /** What to call it, in a line. */
  readonly name: string
  /** Where the page is served from. Blank for a file, and while there is no telling yet. */
  readonly url: string
  /** The workspace file shown, or null for a page that is served. */
  readonly file: string | null
  /** That file's HTML, once it is read. */
  readonly html: string | null
  /** Whether the file is the last copy saved, because the session's sandbox is not running. */
  readonly savedCopy: boolean
  /** The pages the session's agents opened, in the order they did. */
  readonly pages: readonly { readonly target: string; readonly name: string }[]
  /** Shows another page. */
  readonly open: (target: string) => void
  /** Goes to the page before. Null where there is none. */
  readonly back: (() => void) | null
  readonly forward: (() => void) | null
  readonly reload: () => void
  /** What is written in the address field. It is where the page is until a person types. */
  readonly draft: string
  readonly setDraft: (draft: string) => void
  /** Whether the session's sandbox serves pages. Without that, only workspace files can be shown. */
  readonly servesPages: boolean
  /** The page's width in CSS pixels, or 0 to fill the space. */
  readonly width: number
  readonly resize: (width: number) => void
  /** The page's marking tools. Null while there is no page to mark. */
  readonly tools: QuiltControl | null
  readonly agents: {
    /** Whether the session's agents may look at the page. It is one choice for every page. */
    readonly allowed: boolean
    readonly allow: (allowed: boolean) => void
    /** What an agent has just read of the page. */
    readonly read: string | null
  }
}

/** What a bar has already, and the page then leaves out. */
type PlacedPart = 'tools' | 'note'

/** What the page itself needs, beyond what a host is told. */
interface BrowserInside extends BrowserValue {
  readonly runId: string
  readonly reloads: number
  readonly blocked: boolean
  readonly setBlocked: (blocked: boolean) => void
  readonly previewFailed: boolean
  readonly canUpload: boolean
  readonly send: PreviewSend | undefined
  readonly onMarks: MarksChange | undefined
  readonly openSource: ((file: string) => void) | undefined
  readonly reading: boolean
  readonly readError: string | null
  /** Whether the file has changed under the person's marks. */
  readonly outdated: boolean
  readonly showLatest: () => void
  readonly setMarking: (marking: boolean) => void
  readonly setTools: (tools: QuiltControl | null) => void
  readonly setAgentRead: (read: string) => void
  readonly isPlaced: (part: PlacedPart) => boolean
  readonly place: (part: PlacedPart) => () => void
}

const BrowserContext = createContext<BrowserInside | null>(null)

export function useBrowserInside(): BrowserInside {
  const browser = useContext(BrowserContext)

  if (browser === null) {
    throw new Error('Browser parts and useBrowser() need <Browser.Root> above them')
  }

  return browser
}

/** The page the nearest `Browser.Root` shows, and what can be done with it. */
export function useBrowser(): BrowserValue {
  return useBrowserInside()
}

/** Says that a bar has a part of the page's own, so the page does not draw it as well. */
export function usePlaced(part: PlacedPart) {
  const { place } = useBrowserInside()

  useLayoutEffect(() => place(part), [place, part])
}

export interface BrowserRootProps extends PartProps<'div'> {
  /** The session's run. */
  id: string
  /**
   * What to show: a port of the session's sandbox (`3000`, `3000/admin`), an address, or an HTML
   * file of the workspace (`file:site/index.html`). Left out, the page the session's agents opened
   * last, and the next one when they open another.
   */
  target?: string | undefined
  /**
   * Told where the person went. Given, `target` is what is shown, and it is the host's to change.
   * Left out, a page the person picks is shown until `target`, or the page followed, changes.
   */
  onTarget?: ((target: string) => void) | undefined
  /** Takes what the person marked. Return `false` when it could not be taken, to keep the marks. */
  onSend?: PreviewSend | undefined
  /** Told the marks as they change, for a host that sends them with its next message. */
  onMarks?: MarksChange | undefined
  /** Shows the source of a workspace file. Left out, `Browser.Source` draws nothing. */
  onSource?: ((file: string) => void) | undefined
  /** Lets the page be marked without the means to send it. */
  readOnly?: boolean | undefined
}

/** Where the person took the browser, and what it was on: once that changes, it follows again. */
interface Moved {
  readonly from: string
  readonly target: string
}

/**
 * What a browser shows when nobody else keeps it: `target`, or the page the session's agents opened
 * last, until the person goes to another.
 */
export function useFollowedPage(
  runId: string,
  target: string | undefined,
  follows = true,
): readonly [string, (target: string) => void] {
  const latest = useRunProgress(runId).previews.at(-1)
  const [moved, setMoved] = useState<Moved | null>(null)

  const followed = follows && latest !== undefined ? previewAddress(latest.target) : ''
  const from = target ?? `${latest?.seq ?? ''}`
  const shown = moved?.from === from ? moved.target : (target ?? followed)

  return [shown, (next) => setMoved({ from, target: next })]
}

/**
 * A page of the session's: where it is, where it has been and how it is shown, for the parts
 * inside, which stand in any order and need not all be there.
 */
export function BrowserRoot(props: BrowserRootProps) {
  // Where the person went is about one session.
  return <SessionBrowser key={props.id} {...props} />
}

function SessionBrowser({
  id: runId,
  target: given,
  onTarget,
  onSend,
  onMarks,
  onSource,
  readOnly = false,
  render,
  ...props
}: BrowserRootProps) {
  const [followed, follow] = useFollowedPage(runId, given)
  const target = onTarget === undefined ? followed : (given ?? '')
  const retarget = onTarget ?? follow

  const api = useApi()
  const host = useShuttleHost()
  const { data: capabilities } = useQuery(capabilitiesQuery(host))
  const servesPages = capabilities?.previews ?? true
  const { previews, activity } = useRunProgress(runId)

  // Where this session's sandbox answers previews. It does not change, so it is asked once.
  const { data: preview, isError: previewFailed } = useQuery({
    ...api.sandbox.preview.queryOptions({ input: { id: runId }, staleTime: Infinity }),
    enabled: servesPages,
  })

  const [reloads, setReloads] = useState(0)
  const [width, setWidth] = useState(0)
  const [draft, setDraft] = useState(target)
  const [syncedTarget, setSyncedTarget] = useState(target)
  const [history, setHistory] = useState<string[]>(() => (target !== '' ? [target] : []))
  const [index, setIndex] = useState(target === '' ? -1 : 0)
  const [blocked, setBlocked] = useState(false)
  const [tools, setTools] = useState<QuiltControl | null>(null)
  const [agentRead, setAgentRead] = useState<string | null>(null)
  const [placed, setPlaced] = useState<readonly PlacedPart[]>([])
  const agentsAllowed = useAgentsAllowed()

  // The browser may be pointed at another page from outside, as when an agent opens one. The
  // address follows, and the page before it is one step back.
  if (target !== syncedTarget) {
    setSyncedTarget(target)
    setDraft(target)

    if (target !== '' && history[index] !== target) {
      setBlocked(false)
      setHistory([...history.slice(0, index + 1), target])
      setIndex(index + 1)
    }
  }

  const file = workspaceFileOf(target)

  const source = useQuery({
    ...api.sandbox.file.queryOptions({
      input: file === null ? skipToken : { id: runId, path: file },
    }),
    // While the session works, the file is whatever its agents last wrote.
    refetchInterval: activity === 'working' ? WORKING_REREAD_MS : false,
  })

  // The file as it was when the person began marking it. Drawing it again would lose the marks.
  const [held, setHeld] = useState<{ readonly file: string; readonly html: string } | null>(null)

  const content = source.data?.content
  const whole = content != null && source.data?.binary !== true && source.data?.truncated !== true
  const latest = file !== null && whole ? content : null
  const kept = held !== null && held.file === file ? held.html : null
  const html = kept ?? latest

  const url = useMemo(
    () => resolveBrowserTarget(target, preview?.label, preview?.host, host),
    [target, preview, host],
  )

  useEffect(() => {
    if (agentRead !== null) {
      const timer = setTimeout(() => setAgentRead(null), AGENT_READ_MS)
      return () => clearTimeout(timer)
    }
  }, [agentRead])

  const place = useCallback((part: PlacedPart) => {
    setPlaced((current) => [...current, part])

    return () =>
      setPlaced((current) => {
        const at = current.indexOf(part)

        return at === -1 ? current : current.toSpliced(at, 1)
      })
  }, [])

  function open(next: string) {
    const resolved = next.trim()

    if (resolved === '') {
      return
    }

    setBlocked(false)
    setDraft(resolved)
    retarget(resolved)

    if (history[index] === resolved) {
      return
    }

    setHistory((prev) => [...prev.slice(0, index + 1), resolved])
    setIndex((prev) => prev + 1)
  }

  /** Goes to a page it has been on, or null where it has been nowhere that way. */
  function step(delta: number): (() => void) | null {
    const nextIndex = index + delta
    const entry = history[nextIndex]

    if (entry === undefined) {
      return null
    }

    return () => {
      setBlocked(false)
      setIndex(nextIndex)
      setDraft(entry)
      retarget(entry)
    }
  }

  const pages = previews.map((opened) => ({
    target: previewAddress(opened.target),
    name: previewName(opened.target),
  }))

  const send = readOnly ? undefined : onSend
  const tellMarks = readOnly ? undefined : onMarks

  const browser: BrowserInside = {
    runId,
    target,
    name: pages.find((page) => page.target === target)?.name ?? target,
    url,
    file,
    html,
    savedCopy: file !== null && source.data?.source === 'saved',
    pages,
    open,
    back: step(-1),
    forward: step(1),
    reload: () => {
      setBlocked(false)
      setReloads((current) => current + 1)
    },
    reloads,
    draft,
    setDraft,
    servesPages,
    width,
    resize: setWidth,
    tools,
    setTools,
    agents: { allowed: agentsAllowed, allow: allowAgents, read: agentRead },
    setAgentRead,
    blocked,
    setBlocked,
    previewFailed,
    // A host that takes the marks itself takes the screenshot with them: nothing is uploaded here.
    canUpload:
      send !== undefined ||
      tellMarks !== undefined ||
      (capabilities?.modules.includes('assets') ?? true),
    send,
    onMarks: tellMarks,
    openSource: onSource,
    reading: source.isPending,
    readError: source.error?.message ?? null,
    outdated: kept !== null && latest !== null && latest !== kept,
    showLatest: () => setHeld(null),
    setMarking: (marking) =>
      setHeld(marking && file !== null && html !== null ? { file, html } : null),
    isPlaced: (part) => placed.includes(part),
    place,
  }

  const element = useRender({
    defaultTagName: 'div',
    render,
    props: mergeProps<'div'>({}, props),
  })

  return <BrowserContext value={browser}>{element}</BrowserContext>
}
