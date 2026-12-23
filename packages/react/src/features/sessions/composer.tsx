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
  Zap,
} from 'lucide-react'
import {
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
import { harnessName, type AgentIdentity } from './agents'
import { AttachmentTray, releaseAttachments, useComposerAttachments } from './composer-attachments'
import { readDraft, writeDraft } from './composer-drafts'
import { ContextUsage } from './context-usage-meter'
import { HarnessSwitcher } from './harness-switcher'
import { readStoredLlmModel, writeStoredLlmModel, type OpenRouterModelId } from './llm-models'
import { MESSAGE_TEXT_METRICS } from './mentions/highlights'
import { pickOf, picksIn } from './mentions/picks'
import { useComposerMentions } from './mentions/use-composer-mentions'
import { ModelSwitcher } from './model-switcher'
import { recallStep } from './recall'
import type { InterjectionKind } from './session-feed'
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
  // Shuttle's own worker is on a team only as one of its declared members, such as a reviewer's.
  const mentions: Mention[] = ['worker']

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
   * The team of agents the session runs on, which decides what the box offers: asking beside the
   * work where the team has an agent for it, and who a message can be addressed to.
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
  /**
   * The agent whose timeline is open. Messages go to it while it is, unless the sender picks
   * someone else.
   */
  targetThreadId?: string
  /** What the session works from (repos, brief), shown under the composer on the left. None: no line. */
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

/** A button of the box's bottom row: quiet until it is pointed at. */
const ROW_BUTTON =
  'text-icon hover:bg-secondary hover:text-foreground focus-visible:ring-ring/50 ease-snappy inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] transition-[background-color,color,transform] duration-150 outline-none focus-visible:ring-[3px] active:scale-[0.97] disabled:opacity-50'

/** The round button at the end of that row, which sends or stops. */
const ROUND_BUTTON =
  'focus-visible:ring-ring/50 ease-snappy inline-flex size-7 shrink-0 items-center justify-center rounded-full transition-[background-color,opacity,transform] duration-150 outline-none focus-visible:ring-[3px] active:scale-[0.97] disabled:opacity-30'

/** The key that with Enter interrupts and sends: Cmd on a Mac, Ctrl elsewhere. */
const MOD_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl'

/**
 * Whether the session's lead reads a message only when its run ends, as Cursor and Antigravity
 * do. Shuttle's own agents, Codex and Claude Code read one at their next step.
 */
function holdsUntilRunEnds(team: AgentTeam | null): boolean {
  return team?.agents.find((agent) => agent.role === 'lead')?.midRunSteer === false
}

function ComposerBox({
  draftRef,
  runId,
  identities,
  team: sessionTeam = null,
  disabled = false,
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

  // What there is to choose about where the session runs. A host with one model and no other
  // agents leaves nothing, and the box then has no line for it.
  const choosesHarness = hostProvider === null || hostProvider.allowOtherHarnesses !== false
  const choosesModel = hostProvider === null || hostProvider.models.length > 1
  const choices = !llmModelQuery.isPending && (choosesHarness || choosesModel)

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

  // Agents never block the composer: a message can always be written and sent, even while the
  // one before it is still on its way. The one exception is an agent that is not signed in where
  // the session runs, which could only answer with an error.
  //
  // An interrupting message stops what the agent is doing and is read at once. Any other is read
  // at the agent's next step, and can be changed or taken back until then.
  function submit(event?: SubmitEvent, interrupt = false) {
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

    const forceKind = interrupt ? 'correction' : forcedKindOf(sessionTeam, { asking, addressed })
    const aside = asking && !interrupt

    // A question asked beside the work goes to whoever answers those, not to an agent picked.
    const targetThread = aside || effectiveTarget === AUTO ? undefined : effectiveTarget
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
      // Cmd or Ctrl with Enter interrupts the agent and sends.
      submit(undefined, event.metaKey || event.ctrlKey)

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

    // Applies from the lead's next turn, and to sessions started after this unless the host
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

  // What the button does turns on this: with nothing written there is nothing to send.
  const written = text.trim() !== '' || browserContext !== '' || files.attachments.length > 0
  const hasContext = context !== undefined && context !== null

  return (
    <div className="@container relative z-10 -mt-5 shrink-0">
      <div
        aria-hidden
        className="from-background via-background/85 pointer-events-none absolute inset-x-0 top-0 bottom-0 -z-10 bg-linear-to-t via-65% to-transparent"
      />
      {/* By the width of the pane it is in, not the window's: the box can be in a narrow column. */}
      <div className="mx-auto w-full max-w-[51rem] px-3 pt-5 pb-3 @3xl:px-6">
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
            'border-input bg-card focus-within:border-ring relative rounded-2xl border transition-colors duration-150',
            dropping && 'border-ring',
            disabled && 'opacity-60',
          )}
        >
          {dropping ? (
            <div className="bg-card/90 text-foreground pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-2xl text-[13px] font-medium">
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
              placeholder={
                selectedTarget === undefined || asking
                  ? offers.placeholder
                  : `Message ${selectedTarget.label}…`
              }
              aria-label="Message the session"
              className={cn(
                MESSAGE_TEXT_METRICS,
                'text-foreground placeholder:text-placeholder relative block field-sizing-content max-h-[156px] w-full min-w-0 resize-none bg-transparent outline-none',
              )}
            />
          </div>
          <div className="flex min-w-0 items-center justify-between gap-1.5 px-2 pb-2">
            <div className="flex min-w-0 items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Attach files"
                    className={ROW_BUTTON}
                  >
                    <Paperclip className="size-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" align="start">
                  Attach files, or type @ for files and sessions
                </TooltipContent>
              </Tooltip>
              <SteerMenu
                lead={leadOf(sessionTeam)?.label ?? 'Lead'}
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
                        ROW_BUTTON,
                        asking &&
                          'text-route-question w-auto gap-1.5 bg-current/10 px-2 text-[11px] font-medium whitespace-nowrap',
                      )}
                    >
                      <MessageCircleQuestion className="size-3.5 shrink-0" />
                      {/* It says what it does only once it is on: that changes the next message. */}
                      {asking ? <span>Asking beside the work</span> : null}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" align="start">
                    {asking
                      ? 'This message is answered beside the work, which goes on'
                      : 'Ask without interrupting: the next message is answered beside the work'}
                  </TooltipContent>
                </Tooltip>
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
              {harness === 'shuttle' && !llmModelQuery.isPending ? (
                <ContextUsage
                  runId={runId}
                  modelId={model}
                  contextWindow={activeHostModel?.contextWindow}
                />
              ) : null}
              {working && written && !disabled && !gate.blocked ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => submit(undefined, true)}
                      aria-label="Interrupt and send"
                      className={ROW_BUTTON}
                    >
                      <Zap className="size-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" align="end">
                    <span className="inline-flex items-center gap-1">
                      Interrupt and send <Kbd>{MOD_KEY}</Kbd>
                      <Kbd>↵</Kbd>
                    </span>
                  </TooltipContent>
                </Tooltip>
              ) : null}
              {/* One round button: it stops the work until there is a message to send. */}
              {onStop !== undefined && (stopping || (working && !written)) ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      disabled={stopping}
                      onClick={stop}
                      aria-label={stopping ? 'Stopping' : 'Stop the agent'}
                      className={cn(ROUND_BUTTON, 'bg-secondary text-foreground hover:bg-accent')}
                    >
                      {stopping ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : (
                        <Square className="size-2.5 fill-current" />
                      )}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" align="end">
                    {stopping ? 'Stopping…' : 'Stop what the agent is doing'}
                  </TooltipContent>
                </Tooltip>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="submit"
                      disabled={disabled || gate.blocked || !written}
                      aria-label="Send message"
                      className={cn(ROUND_BUTTON, 'bg-primary text-primary-foreground')}
                    >
                      <ArrowUp className="size-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" align="end">
                    <span className="inline-flex items-center gap-1">
                      {working
                        ? holdsUntilRunEnds(sessionTeam)
                          ? 'Send for when the run ends'
                          : 'Send for its next step'
                        : 'Send'}{' '}
                      <Kbd>↵</Kbd>
                    </span>
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>
        </form>
        {working && holdsUntilRunEnds(sessionTeam) && text.trim() !== '' ? (
          <p className="text-muted-foreground mt-2 px-1.5 text-xs">
            {harnessName(harness)} reads a message when its run ends. To have it read now, interrupt
            and send ({MOD_KEY}↵): the run stops and goes on with your message.
          </p>
        ) : null}
        {error !== null || files.rejection !== null ? (
          <p role="alert" className="text-status-failed mt-2 text-xs">
            {error ?? files.rejection}
          </p>
        ) : null}
        {/* One line at any width: the model name truncates before anything wraps. */}
        {/* Inset so its first and last icons sit under the box's own first and last buttons. */}
        {hasContext || choices ? (
          <div className="mt-1.5 flex items-center justify-between gap-2 px-1.5">
            <div className="flex shrink-0 items-center gap-0.5">{context}</div>
            {choices ? (
              <div className="flex min-w-0 flex-1 items-center justify-end gap-0.5">
                {choosesHarness ? (
                  <HarnessSwitcher
                    value={harness}
                    onChange={onHarnessChange}
                    team={handsOn ? team : undefined}
                    onTeamChange={handsOn ? onTeamChange : undefined}
                    disabled={disabled}
                    place={runsAt.place}
                    provider={hostProvider ?? undefined}
                  />
                ) : null}
                {hostProvider === null ? (
                  <ModelSwitcher
                    harness={harness}
                    team={activeTeam}
                    value={model}
                    onChange={onModelChange}
                    vendorChoices={vendorChoices}
                    onVendorChoiceChange={onVendorChoiceChange}
                    disabled={disabled}
                  />
                ) : choosesModel && activeHostModel !== null ? (
                  <HostModelControl
                    provider={hostProvider}
                    value={activeHostModel.id}
                    onChange={onHostModelChange}
                    disabled={disabled}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function SteerMenu({
  lead,
  target,
  onTargetChange,
  targets,
  mentions,
  mention,
  onMentionChange,
  disabled,
}: {
  /** What the team's lead is called, which hands an addressed message on. */
  lead: string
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
  const hasOverride = target !== AUTO || mention !== null

  // With nobody but the lead to aim a message at, there is nothing to steer.
  if (mentions.length === 0 && targets.length < 2) {
    return null
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger
            disabled={disabled}
            aria-label="Choose who the message is for"
            className={cn(
              'hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 data-[state=open]:bg-accent data-[state=open]:text-foreground ease-snappy inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-[background-color,color,transform] duration-150 outline-none focus-visible:ring-[3px] active:scale-[0.97] disabled:opacity-50',
              hasOverride ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            <SlidersHorizontal className="size-3.5" />
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" align="start">
          Choose who it is for
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        side="top"
        sideOffset={8}
        className="w-60"
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {mentions.length > 0 ? (
          <>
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
            {mentions.length > 0 ? <DropdownMenuSeparator /> : null}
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

/** Picks among the models of the host's own inference provider, where it offers several. */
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
