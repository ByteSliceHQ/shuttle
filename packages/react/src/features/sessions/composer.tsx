import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import {
  ArrowUp,
  ChevronDown,
  LoaderCircle,
  MessageCircleQuestion,
  Paperclip,
  SlidersHorizontal,
  Sparkles,
  Square,
  Target,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  type Ref,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type SubmitEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

import type {
  AgentTeam,
  HarnessId,
  HostLlmProvider,
  MessageReferenceInput,
  Team,
  VendorHarnessId,
  VendorModelChoice,
} from '@shuttle/api'
import { cleanUndefined } from '@swirls/looms/core'
import { useRunStore } from '@swirls/looms/react'

import { Button } from '../../components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu'
import { Kbd } from '../../components/ui/panel'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip'
import { cn, errorMessage } from '../../lib/cn'
import { useApi, useShuttleHost, useTenant } from '../../shuttle'
import { SignInGate, useAgentGate, useSessionRunsAt } from '../connections/agent-sign-in'
import { connectionsQuery, sessionDefaultsLocked } from '../connections/queries'
import type { AgentIdentity } from './agents'
import { AttachmentTray, releaseAttachments, useComposerAttachments } from './composer-attachments'
import { readDraft, writeDraft } from './composer-drafts'
import { ContextUsage } from './context-usage-meter'
import { HarnessSwitcher } from './harness-switcher'
import { routeStyles } from './interjection-routes'
import { readStoredLlmModel, writeStoredLlmModel, type OpenRouterModelId } from './llm-models'
import { MESSAGE_TEXT_METRICS } from './mentions/highlights'
import { pickOf, picksIn } from './mentions/picks'
import { useComposerMentions } from './mentions/use-composer-mentions'
import { ModelSwitcher } from './model-switcher'
import { recallStep } from './recall'
import { interjectionKinds, isInterjectionKind, type InterjectionKind } from './session-feed'
import {
  sessionQueries,
  useSetSessionDefaults,
  useSetSessionHarness,
  useSetSessionTeam,
  useSetSessionVendorModel,
} from './session-queries'
import { effectiveTeam } from './team'
import {
  composerAffordances,
  forcedKindOf,
  isAddressed,
  isSteerable,
  leadOf,
  memberNames,
} from './team-routing'

const AUTO = 'auto'
/** Team members a message can be addressed to, as `@<mention>` for the lead to route. */
type Mention = 'worker' | 'codex' | 'claude' | 'cursor' | 'antigravity'

/** The agent each mention addresses, by the name it has on a team. */
const MENTION_MEMBERS: Record<Mention, string> = {
  worker: 'worker',
  codex: 'codex',
  claude: 'claude-code',
  cursor: 'cursor',
  antigravity: 'antigravity',
}

const MENTION_LABELS: Record<Mention, string> = {
  worker: 'Shuttle worker',
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
}

/**
 * The members a message can be addressed to: the ones switched on for the session that the
 * session's team has. A team with none of them, such as one engineer by itself, offers none.
 */
function teamMentions(team: Team, members: readonly string[]): Mention[] {
  const mentions: Mention[] = []

  if (team.workers) {
    mentions.push('worker')
  }

  if (team.codex) {
    mentions.push('codex')
  }

  if (team.claudeCode) {
    mentions.push('claude')
  }

  if (team.cursor) {
    mentions.push('cursor')
  }

  if (team.antigravity) {
    mentions.push('antigravity')
  }

  return mentions.filter((mention) => members.includes(MENTION_MEMBERS[mention]))
}

/** Whether a drag is of files, and not of text or a tab being reordered. */
function carriesFiles(event: DragEvent) {
  return event.dataTransfer.types.includes('Files')
}

const STARTER_KINDS = ['question', 'idea', 'constraint', 'correction'] as const

/** A message as the message box is about to send it, for a host that sends it some other way. */
export interface ComposerMessage {
  /** Chosen here, so whatever records the message can tell a repeat of it. */
  readonly messageId: string
  readonly text: string
  /** How the sender asked for it to be taken. Left out, the session decides. */
  readonly forceKind?: InterjectionKind
  /** The agent it was aimed at. Left out, the session routes it. */
  readonly targetThreadId?: string
  /** Ids of the files attached, already uploaded to the session. */
  readonly attachments: readonly string[]
  /** The files and sessions picked after `@`. */
  readonly references: readonly MessageReferenceInput[]
}

/** Browser captures stay separate from the user's instructions until the message is sent. */
export type AppendDraft = (note: string, capture?: { image?: File }) => boolean

export interface ComposerProps {
  /** Append a reference from a session artifact without submitting or overwriting existing text. */
  draftRef?: Ref<AppendDraft>
  runId: string
  identities: ReadonlyMap<string, AgentIdentity>
  /**
   * The team of agents the session runs on, which decides what the box offers: kinds to pick
   * where intake labels each message, asking beside the work where the lead takes every one.
   * Left out or null, the box is the one of a session from before teams.
   */
  team?: AgentTeam | null
  /**
   * Sends the message in place of the session's own `say`, for a host whose messages reach the
   * session through something of its own. The box is the same: files are still uploaded to the
   * session first, and a message it rejects is handed back to the box with the reason. The
   * message is not shown in the conversation until the session records it.
   */
  send?: (message: ComposerMessage) => Promise<void>
  disabled?: boolean
  showExamples?: boolean
  /**
   * The agent whose timeline is open. Messages go to it while it is, unless the sender picks
   * someone else.
   */
  targetThreadId?: string
  /** What the session works from (repos, brief), shown under the composer on the left. */
  context?: ReactNode
  /**
   * Messages the reader already sent to the session, oldest first. Up in an empty box brings
   * the last one back, and Up again the one before.
   */
  history?: readonly string[]
  /**
   * Stops what the session is doing. Given, the box shows a stop button beside Send while
   * `working` is true. A message can still be written and sent meanwhile.
   */
  onStop?: () => Promise<void>
  /** Whether an agent is in the middle of a turn that `onStop` would stop. */
  working?: boolean
}

/**
 * The message box. What is being written is kept for the session in this browser, so it is
 * still there after leaving the page and coming back, and each session has its own.
 */
export function Composer(props: ComposerProps) {
  // A different session is a different box: its own draft, and nothing left over from the last.
  return <ComposerBox key={props.runId} {...props} />
}

const NO_HISTORY: readonly string[] = []

function ComposerBox({
  draftRef,
  runId,
  identities,
  team: sessionTeam = null,
  disabled = false,
  showExamples = true,
  context,
  targetThreadId,
  send,
  history = NO_HISTORY,
  onStop,
  working = false,
}: ComposerProps) {
  const host = useShuttleHost()
  const api = useApi()
  const queryClient = useQueryClient()
  const [draft] = useState(() => readDraft(runId))
  const [text, setText] = useState(draft.text)
  /** How far back in `history` the box is showing. Null while it shows what is being written. */
  const [recalled, setRecalled] = useState<number | null>(null)
  const [stopping, setStopping] = useState(false)
  const [kind, setKind] = useState<InterjectionKind | typeof AUTO>(AUTO)
  /** Whether the next message is asked beside the work, which goes on without it. */
  const [asking, setAsking] = useState(false)
  const [target, setTarget] = useState<string>(targetThreadId ?? AUTO)
  const [followedThreadId, setFollowedThreadId] = useState(targetThreadId)

  // Opening or leaving an agent's timeline re-aims the composer at it.
  if (followedThreadId !== targetThreadId) {
    setFollowedThreadId(targetThreadId)
    setTarget(targetThreadId ?? AUTO)
  }

  const [model, setModel] = useState<OpenRouterModelId>(() => readStoredLlmModel())
  const [error, setError] = useState<string | null>(null)

  // The session page's loader has read these, so they are here from the first render. A change
  // made below is written to the same queries, which is how the page naming the agent sees it.
  const session = sessionQueries(host, runId)
  const { harness } = useSuspenseQuery(session.harness).data
  const { team } = useSuspenseQuery(session.team).data
  const { choices: vendorChoices } = useSuspenseQuery(session.vendorModels).data
  const llmModelQuery = useQuery(session.llmModel)
  const hostProvider = llmModelQuery.data?.provider ?? null

  const activeHostModel =
    hostProvider === null
      ? null
      : (hostProvider.models.find(
          (entry) => entry.id === (llmModelQuery.data?.model ?? hostProvider.defaultModel),
        ) ??
        hostProvider.models[0] ??
        null)

  // Each change below shows at once: it is written to the session's query before the Worker
  // answers, and taken back if the Worker refuses it.
  const reportRefusal = (cause: Error) => setError(cause.message)
  const setHarness = useSetSessionHarness(runId, reportRefusal)
  const setTeam = useSetSessionTeam(runId, reportRefusal)
  const setVendorModel = useSetSessionVendorModel(runId, reportRefusal)
  const setDefaults = useSetSessionDefaults(reportRefusal)

  const setLlmModel = useMutation(
    api.sessions.llmModel.set.mutationOptions({
      onSuccess: (saved) => {
        queryClient.setQueryData(session.llmModel.queryKey, saved)
      },
      onError: reportRefusal,
    }),
  )

  const say = useMutation(api.sessions.say.mutationOptions())

  const [mention, setMention] = useState<Mention | null>(null)
  const [inputFocused, setInputFocused] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const files = useComposerAttachments(runId)
  const add = files.add
  // Captures live only with this box, like attachments. Keep page data out of localStorage
  // and out of mention matching while the user writes their instructions.
  const [browserContext, setBrowserContext] = useState('')

  useImperativeHandle(
    draftRef,
    (): AppendDraft => (note, capture) => {
      if (disabled || (capture?.image !== undefined && !add([capture.image]))) {
        return false
      }

      if (capture === undefined) {
        setText((current) => (current === '' ? note : current + '\n' + note))
      } else {
        setBrowserContext((current) => (current === '' ? note : current + '\n\n' + note))
      }

      setRecalled(null)
      requestAnimationFrame(() => inputRef.current?.focus())
      return true
    },
    [disabled, add],
  )

  const store = useRunStore(runId)
  const me = useTenant().user
  /** Counts drag enters and leaves, which fire for every element the pointer crosses. */
  const dragDepth = useRef(0)
  const [dropping, setDropping] = useState(false)
  const syncedRunId = useRef<string | null>(null)
  /** Messages go out one at a time, so they arrive in the order they were written. */
  const outbox = useRef<Promise<void>>(Promise.resolve())

  // The model Shuttle runs on is this browser's preference, kept in its storage, unless the host
  // plugged in its own inference provider for this session. Opening an OpenRouter session tells
  // the session what the browser preference is, once.
  const { mutate: syncLlmModel } = setLlmModel
  const llmModelResolved = llmModelQuery.isSuccess

  useEffect(() => {
    if (!llmModelResolved || hostProvider !== null || syncedRunId.current === runId) {
      return
    }

    syncedRunId.current = runId

    syncLlmModel({ id: runId, model: readStoredLlmModel() })
  }, [runId, llmModelResolved, hostProvider, syncLlmModel])

  // Only a Shuttle session has a team to address, and only its members can be.
  // A saved team can name an agent that is not connected. It will not run, so it is not offered.
  const runsAt = useSessionRunsAt(runId)
  // An agent that is not signed in where the session runs would only fail the turn, so the
  // message box offers to sign in there first.
  const gate = useAgentGate(harness, runsAt.place)
  // Until the connections are in, the team shows as saved.
  const { data: connectionsState } = useQuery(connectionsQuery(host))
  const connections = connectionsState?.connections
  // The host keeps the defaults for new sessions as they are: a change here is this session's.
  const defaultsLocked = sessionDefaultsLocked(connectionsState)
  const activeTeam = connections ? effectiveTeam(team, connections, runsAt.place) : team
  const mentions = harness === 'shuttle' ? teamMentions(activeTeam, memberNames(sessionTeam)) : []

  const offers = composerAffordances(sessionTeam, asking)
  // The picker's team section says who the lead may hand work to, which a lead with nobody to
  // hand it to has no use for.
  const handsOn = memberNames(sessionTeam).length > 0
  const hybrid = mentions.some((member) => member !== 'worker')

  const activeMention = mention !== null && hybrid && mentions.includes(mention) ? mention : null

  const targets = [...identities.values()].filter((identity) =>
    isSteerable(identity.definitionName, sessionTeam),
  )

  const selectedTarget =
    target === AUTO ? undefined : targets.find((identity) => identity.threadId === target)

  const effectiveTarget = selectedTarget?.threadId ?? AUTO

  const mentionMenu = useComposerMentions({
    runId,
    text,
    setText,
    inputRef,
    active: inputFocused && !disabled,
    editable: !disabled,
    agents: (hybrid ? mentions : []).map((member) => ({
      id: member,
      label: MENTION_LABELS[member],
    })),
    onPickAgent: (id) => setMention(mentions.find((member) => member === id) ?? null),
    initialPicks: draft.references.map(pickOf),
  })

  // What is being written is kept as it changes, and forgotten once it is sent or cleared.
  const { picks } = mentionMenu

  useEffect(() => {
    writeDraft(runId, { text, references: picksIn(text, picks).map((pick) => pick.shown) })
  }, [runId, text, picks])

  const revealExamples =
    showExamples &&
    offers.kinds &&
    inputFocused &&
    text.length === 0 &&
    browserContext === '' &&
    !disabled

  // Agents never block the composer: a message can always be written and sent, even while the
  // one before it is still on its way. The one exception is an agent that is not signed in where
  // the session runs, which could only answer with an error.
  function submit(event?: SubmitEvent) {
    event?.preventDefault()

    if (disabled || gate.blocked) {
      return
    }

    const typed = text.trim()
    const content = [typed, browserContext.trim()].filter((part) => part !== '').join('\n\n')

    // A message may be files alone.
    if (content === '' && files.attachments.length === 0) {
      inputRef.current?.focus()
      return
    }

    if (files.attachments.some((attachment) => attachment.status === 'error')) {
      setError('Remove the file that could not be uploaded, or attach it again.')
      return
    }

    const sending = files.take()
    const sendingReferences = mentionMenu.take(typed)

    const message =
      activeMention !== null && content !== '' ? `@${activeMention} ${content}` : content

    // A message addressed to an agent is work for it, so it must not be answered as a question.
    const addressed = activeMention !== null || (hybrid && isAddressed(typed, sessionTeam))

    const forceKind = forcedKindOf(sessionTeam, {
      asking,
      addressed,
      kind: kind === AUTO ? undefined : kind,
    })

    // A question asked beside the work goes to whoever answers those, not to an agent picked.
    const targetThread = asking || effectiveTarget === AUTO ? undefined : effectiveTarget
    setError(null)
    // Asking beside the work is for the one message.
    setAsking(false)
    setText('')
    setBrowserContext('')
    setRecalled(null)
    inputRef.current?.focus()

    outbox.current = outbox.current
      .then(async () => {
        // Files still on their way finish first, so the message never arrives without them.
        const uploaded = await Promise.all(sending.map((attachment) => attachment.uploaded))

        const messageId = crypto.randomUUID()

        // The host sends it its own way, and the conversation shows it once the session has it.
        if (send !== undefined) {
          await send({
            messageId,
            text: message,
            forceKind,
            targetThreadId: targetThread,
            attachments: uploaded.map((asset) => asset.id),
            references: sendingReferences.map((reference) => reference.input),
          })

          releaseAttachments(sending)

          return
        }

        // The store reports a failed send in its own words; this keeps the Worker's reason.
        let refused: unknown

        // The message shows in the conversation at once, as the session will record it. If the
        // send fails it is taken back out and handed back to the message box below.
        await store
          .commit(
            {
              type: 'shuttle.user.said',
              // Fields that are not set are left out of the event.
              payload: cleanUndefined({
                messageId,
                text: message,
                forceKind,
                targetThreadId: targetThread,
                author: { id: me.id, name: me.name === '' ? me.email : me.name },
                attachments:
                  uploaded.length > 0 ? uploaded.map((asset) => ({ ...asset })) : undefined,
                references:
                  sendingReferences.length > 0
                    ? sendingReferences.map((reference) => ({ ...reference.shown }))
                    : undefined,
              }),
            },
            {
              optimistic: true,
              // The key the session's `say` signal records the message under.
              idempotencyKey: `shuttle-say:${messageId}`,
              send: () =>
                say
                  .mutateAsync({
                    id: runId,
                    messageId,
                    text: message,
                    forceKind,
                    targetThreadId: targetThread,
                    attachments: uploaded.map((asset) => asset.id),
                    references: sendingReferences.map((reference) => reference.input),
                  })
                  .then(
                    () => {},
                    (cause: unknown) => {
                      refused = cause

                      throw cause
                    },
                  ),
            },
          )
          .catch((cause: unknown) => {
            throw refused ?? cause
          })

        releaseAttachments(sending)
      })
      .catch((cause: unknown) => {
        // Hand the message back unless something new has been written since.
        setText((current) => (current.trim() === '' ? typed : current))
        mentionMenu.restore(sendingReferences)

        setBrowserContext((current) =>
          [browserContext, current].filter((part) => part !== '').join('\n\n'),
        )

        files.restore(sending)
        setError(errorMessage(cause))
      })
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionMenu.onKeyDown(event)) {
      return
    }

    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()

      return
    }

    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return
    }

    const step = recallStep(event.key, {
      history,
      index: recalled,
      text,
      caretStart: event.currentTarget.selectionStart,
      caretEnd: event.currentTarget.selectionEnd,
    })

    if (step !== undefined) {
      event.preventDefault()
      setRecalled(step.index)
      setText(step.text)
    }
  }

  function stop() {
    if (onStop === undefined || stopping) {
      return
    }

    setStopping(true)
    setError(null)

    onStop()
      .catch((cause: unknown) => setError(errorMessage(cause)))
      .finally(() => setStopping(false))
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const pasted = [...event.clipboardData.files]

    // A screenshot or copied file is attached.
    if (pasted.length > 0) {
      event.preventDefault()
      files.add(pasted)
      return
    }

    // Text copied from a message, or from this box, brings its mentions with it as picks.
    mentionMenu.onPaste(event)
  }

  function onDragEnter(event: DragEvent) {
    if (disabled || !carriesFiles(event)) {
      return
    }

    event.preventDefault()
    dragDepth.current += 1
    setDropping(true)
  }

  function onDragLeave(event: DragEvent) {
    if (!carriesFiles(event)) {
      return
    }

    dragDepth.current = Math.max(0, dragDepth.current - 1)

    if (dragDepth.current === 0) {
      setDropping(false)
    }
  }

  function onDrop(event: DragEvent) {
    if (disabled || !carriesFiles(event)) {
      return
    }

    event.preventDefault()
    dragDepth.current = 0
    setDropping(false)
    files.add([...event.dataTransfer.files])
    inputRef.current?.focus()
  }

  function onHarnessChange(next: HarnessId) {
    setError(null)

    // Applies from this session's next turn, and to sessions started after this unless the host
    // keeps the defaults as they are.
    setHarness.mutate({ id: runId, harness: next })

    if (!defaultsLocked) {
      setDefaults.mutate({ harness: next })
    }
  }

  function onTeamChange(next: Team) {
    setError(null)

    // Applies from the conductor's next turn, and to sessions started after this unless the host
    // keeps the defaults as they are.
    setTeam.mutate({ id: runId, team: next })

    if (!defaultsLocked) {
      setDefaults.mutate({ team: next })
    }
  }

  function onModelChange(next: OpenRouterModelId) {
    setModel(next)
    writeStoredLlmModel(next)
    setError(null)

    setLlmModel.mutate({ id: runId, model: next })
  }

  function onHostModelChange(next: string) {
    setError(null)
    setLlmModel.mutate({ id: runId, model: next })
  }

  function onVendorChoiceChange(agent: VendorHarnessId, choice: VendorModelChoice) {
    setError(null)

    // Applies from that agent's next turn.
    setVendorModel.mutate({ id: runId, harness: agent, ...choice })
  }

  return (
    <div className="relative z-10 -mt-5 shrink-0 px-4 pt-5 pb-2.5 sm:px-6">
      <div
        aria-hidden
        className="from-background via-background/85 pointer-events-none absolute inset-x-0 top-0 bottom-0 -z-10 bg-linear-to-t via-65% to-transparent"
      />
      <div className="@container mx-auto w-full max-w-3xl">
        {showExamples && offers.kinds ? (
          <StarterSuggestions
            visible={revealExamples}
            onPick={(example) => {
              setText(example)
              setKind(AUTO)
              inputRef.current?.focus()
            }}
          />
        ) : null}

        <form
          onSubmit={submit}
          onDragEnter={onDragEnter}
          onDragOver={(event) => {
            // Without this the browser opens a dropped file in place of the page.
            if (carriesFiles(event)) {
              event.preventDefault()
            }
          }}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={cn(
            'bg-card focus-within:border-ring/60 focus-within:ring-ring/20 relative rounded-xl border shadow-lg shadow-black/20 transition-[border-color,box-shadow] duration-150 focus-within:ring-[3px]',
            dropping && 'border-brand/70 ring-brand/25 ring-[3px]',
          )}
        >
          {dropping ? (
            <div className="bg-card/90 text-foreground pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-xl text-[13px] font-medium">
              <Paperclip className="size-4" />
              Drop files to attach
            </div>
          ) : null}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            tabIndex={-1}
            onChange={(event) => {
              files.add([...(event.target.files ?? [])])
              // Cleared so choosing the same file again still fires a change.
              event.target.value = ''
              inputRef.current?.focus()
            }}
          />
          {gate.blocked && gate.connection && runsAt.place !== null ? (
            <SignInGate
              connection={gate.connection}
              place={runsAt.place}
              onSignedIn={gate.reload}
              onMoveToCloud={() => {
                setError(null)
                runsAt.moveToCloud().catch((cause: unknown) => setError(errorMessage(cause)))
              }}
            />
          ) : null}
          {mentionMenu.menu}
          {browserContext !== '' ? (
            <div className="bg-secondary mx-3 mt-3 flex items-start gap-2 rounded-lg px-2 py-1 text-xs">
              <details className="min-w-0 flex-1">
                <summary className="cursor-pointer truncate leading-6">
                  {browserContext.split('\n', 1)[0]}
                </summary>
                <textarea
                  aria-label="Browser context"
                  className="bg-background mt-1 max-h-40 w-full rounded p-2 font-mono text-[11px]"
                  rows={6}
                  value={browserContext}
                  onChange={(event) => setBrowserContext(event.target.value)}
                />
              </details>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Remove browser context"
                onClick={() => setBrowserContext('')}
              >
                <X />
              </Button>
            </div>
          ) : null}
          <AttachmentTray attachments={files.attachments} onRemove={files.remove} />
          <div className="relative">
            {mentionMenu.highlights}
            <textarea
              ref={inputRef}
              value={text}
              {...mentionMenu.inputProps}
              onChange={(event) => {
                setText(event.target.value)
                // The reader is writing now, so the arrows are the caret's again.
                setRecalled(null)
                mentionMenu.onTextChange(event.target.value, event.target.selectionStart)
              }}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onFocus={() => setInputFocused(true)}
              onBlur={() => setInputFocused(false)}
              rows={1}
              disabled={disabled}
              placeholder={offers.placeholder}
              aria-label="Message the session"
              className={cn(
                MESSAGE_TEXT_METRICS,
                'placeholder:text-muted-foreground/70 relative block field-sizing-content max-h-48 min-h-11 w-full resize-none bg-transparent outline-none disabled:opacity-50',
              )}
            />
          </div>
          <div className="flex items-center justify-between gap-1.5 px-2 pb-2">
            <div className="flex min-w-0 items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Attach files"
                    className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 ease-snappy inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-[background-color,color,transform] duration-150 outline-none focus-visible:ring-[3px] active:scale-[0.97] disabled:opacity-50"
                  >
                    <Paperclip className="size-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" align="start">
                  Attach images, video, audio or files
                </TooltipContent>
              </Tooltip>
              <SteerMenu
                kinds={offers.kinds}
                lead={leadOf(sessionTeam)?.label ?? 'Conductor'}
                kind={kind}
                onKindChange={setKind}
                target={effectiveTarget}
                onTargetChange={setTarget}
                targets={targets}
                mentions={hybrid ? mentions : []}
                mention={activeMention}
                onMentionChange={setMention}
                disabled={disabled}
              />
              {activeMention !== null ? (
                <OverridePill
                  label={`@${activeMention}`}
                  icon={<Target className="size-3 shrink-0 opacity-75" />}
                  clearLabel={`Stop addressing ${MENTION_LABELS[activeMention]}`}
                  onClear={() => setMention(null)}
                />
              ) : null}
              {offers.askAside ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={asking}
                      aria-label="Ask without interrupting"
                      onClick={() => {
                        setAsking((current) => !current)
                        inputRef.current?.focus()
                      }}
                      className={cn(
                        'hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 ease-snappy inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium whitespace-nowrap transition-[background-color,color,transform] duration-150 outline-none focus-visible:ring-[3px] active:scale-[0.97] disabled:opacity-50',
                        asking
                          ? 'text-route-question bg-current/10 ring-1 ring-current/15 ring-inset'
                          : 'text-muted-foreground',
                      )}
                    >
                      <MessageCircleQuestion className="size-3.5 shrink-0" />
                      {/* Icon only where the composer is narrow, so the row stays on one line. */}
                      <span className="hidden @md:inline">Ask without interrupting</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" align="start">
                    {asking
                      ? 'This message is answered beside the work, which goes on'
                      : 'Have the next message answered beside the work, which goes on'}
                  </TooltipContent>
                </Tooltip>
              ) : null}
              {offers.kinds && kind !== AUTO ? (
                <OverridePill
                  label={routeStyles[kind].label}
                  icon={
                    <span className={cn('size-1.5 shrink-0 rounded-full', routeStyles[kind].dot)} />
                  }
                  clearLabel={`Reset route from ${routeStyles[kind].label}`}
                  onClear={() => setKind(AUTO)}
                />
              ) : null}
              {selectedTarget ? (
                <OverridePill
                  label={selectedTarget.label}
                  icon={<Target className="size-3 shrink-0 opacity-75" />}
                  clearLabel={`Reset target from ${selectedTarget.label}`}
                  onClear={() => setTarget(AUTO)}
                />
              ) : null}
            </div>

            <div className="flex min-w-0 items-center gap-1">
              {onStop !== undefined && (working || stopping) ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      disabled={stopping}
                      onClick={stop}
                      aria-label={stopping ? 'Stopping' : 'Stop the agent'}
                      className="rounded-lg"
                    >
                      {stopping ? <LoaderCircle className="animate-spin" /> : <Square />}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" align="end">
                    {stopping ? 'Stopping…' : 'Stop what the agent is doing'}
                  </TooltipContent>
                </Tooltip>
              ) : null}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="submit"
                    variant={disabled || gate.blocked ? 'secondary' : 'brand'}
                    size="icon-sm"
                    disabled={disabled || gate.blocked}
                    aria-label="Send message"
                    className="rounded-lg"
                  >
                    <ArrowUp />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" align="end">
                  <span className="inline-flex items-center gap-1">
                    Send <Kbd>↵</Kbd>
                  </span>
                </TooltipContent>
              </Tooltip>
            </div>
          </div>
        </form>
        {error !== null || files.rejection !== null ? (
          <p role="alert" className="text-status-failed mt-2 text-xs">
            {error ?? files.rejection}
          </p>
        ) : null}
        {/* One line at any width: the model name truncates before anything wraps. */}
        {/* Inset so its first and last icons sit under the steer and send buttons. */}
        <div className="mt-1.5 flex items-center justify-between gap-2 px-1.5">
          <div className="flex shrink-0 items-center gap-0.5">{context}</div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-0.5">
            {llmModelQuery.isPending ? null : hostProvider !== null && activeHostModel !== null ? (
              <>
                {hostProvider.allowOtherHarnesses !== false ? (
                  <HarnessSwitcher
                    value={harness}
                    onChange={onHarnessChange}
                    team={handsOn ? team : undefined}
                    onTeamChange={handsOn ? onTeamChange : undefined}
                    disabled={disabled}
                    place={runsAt.place}
                    provider={hostProvider}
                  />
                ) : null}
                <HostModelControl
                  provider={hostProvider}
                  value={activeHostModel.id}
                  onChange={onHostModelChange}
                  disabled={disabled}
                />
                {harness === 'shuttle' ? (
                  <ContextUsage
                    runId={runId}
                    modelId={model}
                    contextWindow={activeHostModel.contextWindow}
                  />
                ) : null}
              </>
            ) : (
              <>
                <HarnessSwitcher
                  value={harness}
                  onChange={onHarnessChange}
                  team={handsOn ? team : undefined}
                  onTeamChange={handsOn ? onTeamChange : undefined}
                  disabled={disabled}
                  place={runsAt.place}
                />
                <ModelSwitcher
                  harness={harness}
                  team={activeTeam}
                  value={model}
                  onChange={onModelChange}
                  vendorChoices={vendorChoices}
                  onVendorChoiceChange={onVendorChoiceChange}
                  disabled={disabled}
                />
                {harness === 'shuttle' ? <ContextUsage runId={runId} modelId={model} /> : null}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function StarterSuggestions({
  visible,
  onPick,
}: {
  visible: boolean
  onPick: (example: string) => void
}) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [fadeLeft, setFadeLeft] = useState(false)
  const [fadeRight, setFadeRight] = useState(true)

  const syncEdges = useCallback(() => {
    const el = scrollerRef.current

    if (!el) {
      return
    }

    setFadeLeft(el.scrollLeft > 2)
    setFadeRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2)
  }, [])

  useEffect(() => {
    const el = scrollerRef.current

    if (!el) {
      return
    }

    syncEdges()
    const observer = new ResizeObserver(syncEdges)
    observer.observe(el)

    return () => observer.disconnect()
  }, [syncEdges])

  const maskImage =
    fadeLeft && fadeRight
      ? 'linear-gradient(to right, transparent, black 28px, black calc(100% - 28px), transparent)'
      : fadeLeft
        ? 'linear-gradient(to right, transparent, black 28px)'
        : fadeRight
          ? 'linear-gradient(to right, black calc(100% - 28px), transparent)'
          : undefined

  return (
    <div
      inert={!visible}
      className={cn(
        'ease-snappy grid transition-[grid-template-rows,opacity,margin-bottom] duration-180 motion-reduce:transition-none',
        visible ? 'mb-2 grid-rows-[1fr] opacity-100' : 'mb-0 grid-rows-[0fr] opacity-0',
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          ref={scrollerRef}
          onScroll={syncEdges}
          style={maskImage === undefined ? undefined : { maskImage }}
          className="flex [scrollbar-width:none] items-center gap-1.5 overflow-x-auto pb-0.5 [&::-webkit-scrollbar]:hidden"
        >
          {STARTER_KINDS.map((example) => {
            const style = routeStyles[example]
            const Icon = style.icon

            return (
              <button
                key={example}
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPick(style.example)}
                className="text-muted-foreground hover:text-foreground hover:bg-accent/60 bg-card/60 ease-snappy inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] whitespace-nowrap transition-[background-color,color,transform] duration-150 active:scale-[0.97]"
              >
                <Icon className={cn('size-3 shrink-0', style.tone)} />
                {style.example}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function SteerMenu({
  kinds,
  lead,
  kind,
  onKindChange,
  target,
  onTargetChange,
  targets,
  mentions,
  mention,
  onMentionChange,
  disabled,
}: {
  /** Whether a message has a kind to pick: only where intake labels each one. */
  kinds: boolean
  /** What the team's lead is called, which hands an addressed message on. */
  lead: string
  kind: InterjectionKind | typeof AUTO
  onKindChange: (next: InterjectionKind | typeof AUTO) => void
  target: string
  onTargetChange: (next: string) => void
  targets: readonly AgentIdentity[]
  /** Team members the message can be addressed to. Empty outside a hybrid session. */
  mentions: readonly Mention[]
  mention: Mention | null
  onMentionChange: (next: Mention | null) => void
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const hasOverride = (kinds && kind !== AUTO) || target !== AUTO || mention !== null

  // A team whose lead takes every message, with nobody else to aim one at, has nothing to steer.
  if (!kinds && mentions.length === 0 && targets.length === 0) {
    return null
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger
            disabled={disabled}
            aria-label="Steer routing and target"
            className={cn(
              'hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 data-[state=open]:bg-accent data-[state=open]:text-foreground ease-snappy inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-[background-color,color,transform] duration-150 outline-none focus-visible:ring-[3px] active:scale-[0.97] disabled:opacity-50',
              hasOverride ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            <SlidersHorizontal className="size-3.5" />
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" align="start">
          Steer routing & target
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        side="top"
        sideOffset={8}
        className="w-60"
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {kinds ? (
          <>
            <DropdownMenuLabel>Route as</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={kind}
              onValueChange={(value) => onKindChange(isInterjectionKind(value) ? value : AUTO)}
            >
              <DropdownMenuRadioItem value={AUTO} description="Intake classifies the message">
                <Sparkles className="text-muted-foreground size-3 shrink-0" />
                <span>Auto route</span>
              </DropdownMenuRadioItem>
              {interjectionKinds.map((option) => (
                <DropdownMenuRadioItem
                  key={option}
                  value={option}
                  description={routeStyles[option].description}
                >
                  <span className={cn('size-1.5 shrink-0 rounded-full', routeStyles[option].dot)} />
                  <span>{routeStyles[option].label}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        ) : null}

        {mentions.length > 0 ? (
          <>
            {kinds ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel>Hand to</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={mention ?? AUTO}
              // `AUTO` is not a member, so it clears the mention.
              onValueChange={(next) =>
                onMentionChange(mentions.find((member) => member === next) ?? null)
              }
            >
              <DropdownMenuRadioItem
                value={AUTO}
                description={`The ${lead.toLowerCase()} picks who does it`}
              >
                <span>{lead} decides</span>
              </DropdownMenuRadioItem>
              {mentions.map((member) => (
                <DropdownMenuRadioItem
                  key={member}
                  value={member}
                  description={`Sent as @${member} for the ${lead.toLowerCase()} to pass on`}
                >
                  <span>{MENTION_LABELS[member]}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        ) : null}

        {targets.length > 0 ? (
          <>
            {kinds || mentions.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel>Target agent</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={target} onValueChange={onTargetChange}>
              <DropdownMenuRadioItem value={AUTO} description="Session picks the recipient">
                <Target className="text-muted-foreground size-3 shrink-0" />
                <span>Any agent</span>
              </DropdownMenuRadioItem>
              {targets.map((identity) => (
                <DropdownMenuRadioItem
                  key={identity.threadId}
                  value={identity.threadId}
                  description={identity.role.blurb}
                >
                  <span>{identity.label}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function OverridePill({
  label,
  icon,
  clearLabel,
  onClear,
}: {
  label: string
  icon: ReactNode
  clearLabel: string
  onClear: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClear}
      aria-label={clearLabel}
      className="bg-secondary/80 text-foreground hover:bg-accent ease-snappy inline-flex h-6 max-w-32 min-w-0 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium transition-[background-color,color,transform] duration-150 active:scale-[0.97]"
    >
      {icon}
      <span className="truncate">{label}</span>
      <X className="text-muted-foreground size-3 shrink-0" />
    </button>
  )
}

/**
 * Renders the host-supplied inference provider in the composer footer. When only one model is
 * offered, shows a crisp informational pill; when several are offered, opens a clean picker.
 */
function HostModelControl({
  provider,
  value,
  onChange,
  disabled,
}: {
  provider: HostLlmProvider
  value: string
  onChange: (modelId: string) => void
  disabled: boolean
}) {
  const active = provider.models.find((entry) => entry.id === value) ?? provider.models[0]

  const label = active?.shortLabel ?? active?.label ?? provider.providerLabel

  if (provider.models.length <= 1) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            aria-label={`Inference provider: ${provider.providerLabel}`}
            className="text-muted-foreground inline-flex h-7 max-w-44 min-w-0 shrink items-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap select-none sm:max-w-56"
          >
            <Sparkles className="size-3 shrink-0 opacity-75" />
            <span className="truncate">{label}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" align="end">
          {active?.description ?? provider.providerLabel}
        </TooltipContent>
      </Tooltip>
    )
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={`${provider.providerLabel} model`}
        className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 data-[state=open]:bg-accent data-[state=open]:text-foreground ease-snappy flex h-7 max-w-44 min-w-0 shrink items-center gap-1 rounded-md px-2 text-xs whitespace-nowrap transition-[background-color,color,transform] duration-150 outline-none focus-visible:ring-[3px] active:scale-[0.97] disabled:opacity-50 sm:max-w-56"
      >
        <Sparkles className="size-3 shrink-0 opacity-75" />
        <span className="truncate">{label}</span>
        <ChevronDown className="size-3 shrink-0 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" sideOffset={8} className="w-64">
        <DropdownMenuLabel>{provider.providerLabel}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {provider.models.map((entry) => (
            <DropdownMenuRadioItem key={entry.id} value={entry.id} description={entry.description}>
              <span>{entry.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
