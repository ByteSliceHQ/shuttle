import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type RefObject,
} from 'react'

import type {
  AgentTeam,
  HarnessId,
  HostLlmProvider,
  MessageReferenceInput,
  Team,
  VendorHarnessId,
  VendorModelChoice,
  VendorModelChoices,
} from '@shuttle/api'
import { cleanUndefined } from '@swirls/looms/core'
import { useRunStore } from '@swirls/looms/react'

import { errorMessage } from '../../lib/cn'
import { useComposer, type ComposerSubmission, type ComposerValue } from '../../parts/composer'
import { useApi, useShuttleHost, useTenant } from '../../shuttle'
import { useAgentGate, useSessionRunsAt } from '../connections/agent-sign-in'
import type { SignInPlace } from '../connections/places'
import { connectionsQuery, sessionDefaultsLocked } from '../connections/queries'
import { harnessName, type AgentIdentity } from './agents'
import { releaseAttachments, useComposerAttachments } from './composer-attachments'
import { readDraft, writeDraft } from './composer-drafts'
import { readStoredLlmModel, writeStoredLlmModel, type OpenRouterModelId } from './llm-models'
import { pickOf, picksIn } from './mentions/picks'
import { splitMentions, type MentionSpan } from './mentions/tokens'
import { useComposerMentions, type MentionMenuState } from './mentions/use-composer-mentions'
import { useSteadySession } from './session'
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

export interface SessionComposerOptions {
  /**
   * Sends a message in place of the session's own `say`, for a host whose messages reach the session
   * through something of its own (a thread that carries a stopped session on, say). The box is the same:
   * files are still uploaded to the session first, and a message it rejects is handed back with the
   * reason. The message is not in the conversation until the session records it.
   */
  readonly send?: ((message: ComposerMessage) => Promise<void>) | undefined
  /**
   * Whether the box takes no message. Left out, it takes them until the session's run has ended. A host
   * that carries an ended session on through `send` says `false`.
   */
  readonly disabled?: boolean | undefined
  /**
   * Whether the box can stop an agent in the middle of a turn. Left out, it can. `false` is for a page
   * that stops the session some other way.
   */
  readonly stop?: boolean | undefined
}

/** A member of the team a message can be handed to. */
export interface ComposerMember {
  readonly id: string
  readonly label: string
}

/** Who the message being written is for. With nothing chosen, the session's lead decides. */
export interface ComposerRecipient {
  /** What the team's lead is called, which hands an addressed message on. */
  readonly lead: string
  /** The members a message can be handed to. None for a lead with nobody to hand work to. */
  readonly members: readonly ComposerMember[]
  readonly member: ComposerMember | null
  readonly handTo: (id: string | null) => void
  /** The agents at work that a message can be aimed at. */
  readonly agents: readonly AgentIdentity[]
  readonly agent: AgentIdentity | null
  readonly aimAt: (threadId: string | null) => void
}

/** What the session runs on, and changing it from its next turn. */
export interface ComposerAgentChoice {
  readonly harness: HarnessId
  readonly setHarness: (harness: HarnessId) => void
  /** Who the lead may hand work to. Left out for a lead with nobody to hand it to. */
  readonly team: Team | undefined
  readonly setTeam: (team: Team) => void
  /** Where the session runs, for saying whether an agent is signed in there. */
  readonly place: SignInPlace | null
  readonly provider: HostLlmProvider | null
  /** Why Shuttle's own loop cannot run in this session, for want of a model key. Null when it can. */
  readonly unavailable: string | null
  /** Asks again whether it can, for a key that was added since. */
  readonly refresh: () => void
}

/** The models to choose among: the host's own, or the ones each agent offers. */
export type ComposerModelChoice =
  | {
      readonly kind: 'host'
      readonly provider: HostLlmProvider
      readonly model: string
      readonly setModel: (model: string) => void
    }
  | {
      readonly kind: 'agents'
      readonly harness: HarnessId
      readonly team: Team
      readonly model: OpenRouterModelId
      readonly setModel: (model: OpenRouterModelId) => void
      readonly vendorModels: VendorModelChoices
      readonly setVendorModel: (harness: VendorHarnessId, choice: VendorModelChoice) => void
    }

/** What was taken from a page for the message, kept apart from what the person writes. */
export interface ComposerCapture {
  readonly text: string
  readonly setText: (text: string) => void
  readonly remove: () => void
}

/** A session's message box: a message box, with what a session adds to it. */
export interface SessionComposerValue extends ComposerValue {
  /** What `@` offers, while it is being typed. */
  readonly mentions: MentionMenuState | null
  /** The text in stretches, for marking the mentions in it. */
  readonly spans: readonly MentionSpan[]
  /** The layer the marks are drawn on, which scrolls with the text box. */
  readonly highlightRef: RefObject<HTMLDivElement | null>
  readonly capture: ComposerCapture | null
  readonly recipient: ComposerRecipient
  /** Asking beside the work, which goes on without the message. Null for a team with nobody to ask. */
  readonly aside: { readonly asking: boolean; readonly setAsking: (asking: boolean) => void } | null
  /** What the session's agent is called. */
  readonly agentName: string
  /** Whether the agent reads a message only when its run ends, and not at its next step. */
  readonly holdsUntilRunEnds: boolean
  /** The agent has to be signed in where the session runs before a message can be sent. */
  readonly signIn: ComposerSignIn | null
  readonly agentChoice: ComposerAgentChoice | null
  readonly modelChoice: ComposerModelChoice | null
  /** What the context meter reads. Null for an agent that keeps its own context. */
  readonly usage: { readonly model: OpenRouterModelId; readonly window: number | undefined } | null
}

/** The agent a session needs signed in, and where. */
export interface ComposerSignIn {
  readonly connection: NonNullable<ReturnType<typeof useAgentGate>['connection']>
  readonly place: SignInPlace
  readonly onSignedIn: () => Promise<void>
  readonly onMoveToCloud: () => void
}

/**
 * Whether the session's lead reads a message only when its run ends, as Cursor and Antigravity
 * do. Shuttle's own agents, Codex and Claude Code read one at their next step.
 */
function holdsUntilRunEnds(team: AgentTeam | null): boolean {
  return team?.agents.find((agent) => agent.role === 'lead')?.midRunSteer === false
}

/**
 * A session's message box. What is being written is kept for the session in this browser, so it is still
 * there after leaving the page and coming back. A different session is a different box: key by its id.
 */
export function useSessionComposer({
  send,
  disabled: given,
  stop: offersStop = true,
}: SessionComposerOptions): SessionComposerValue {
  const { runId, draftRef, identities, team: sessionTeam, ...page } = useSteadySession()
  const { openThreadId, activity, feed } = page
  const disabled = given ?? page.summary.finished
  const host = useShuttleHost()
  const api = useApi()
  const queryClient = useQueryClient()
  const me = useTenant().user
  const store = useRunStore(runId)
  const [draft] = useState(() => readDraft(runId))
  const [text, setText] = useState(draft.text)
  /** Whether the next message is asked beside the work. */
  const [asking, setAsking] = useState(false)
  const [target, setTarget] = useState<string | null>(openThreadId ?? null)
  const [followedThreadId, setFollowedThreadId] = useState(openThreadId)
  const [model, setModel] = useState<OpenRouterModelId>(() => readStoredLlmModel())
  const [mention, setMention] = useState<Mention | null>(null)
  const [inputFocused, setInputFocused] = useState(false)
  // Captures live only with this box, like files. Keep page data out of localStorage and out of
  // mention matching while the person writes their instructions.
  const [captured, setCaptured] = useState('')
  /** Messages go out one at a time, so they arrive in the order they were written. */
  const outbox = useRef<Promise<void>>(Promise.resolve())
  const syncedRunId = useRef<string | null>(null)

  // Opening or leaving an agent's timeline re-aims the box at it.
  if (followedThreadId !== openThreadId) {
    setFollowedThreadId(openThreadId)
    setTarget(openThreadId ?? null)
  }

  // The session page's loader has read these, so they are here from the first render. A change
  // made below is written to the same queries, which is how the page naming the agent sees it.
  const session = sessionQueries(host, runId)
  const { harness } = useSuspenseQuery(session.harness).data
  const { team } = useSuspenseQuery(session.team).data
  const { choices: vendorModels } = useSuspenseQuery(session.vendorModels).data
  const llmModelQuery = useQuery(session.llmModel)
  const provider = llmModelQuery.data?.provider ?? null

  const hostModel =
    provider === null
      ? null
      : (provider.models.find(
          (entry) => entry.id === (llmModelQuery.data?.model ?? provider.defaultModel),
        ) ??
        provider.models[0] ??
        null)

  // An agent that is not signed in where the session runs would only fail the turn, so the box offers
  // to sign in there first.
  const runsAt = useSessionRunsAt(runId)
  const gate = useAgentGate(harness, runsAt.place)
  const { data: connectionsState } = useQuery(connectionsQuery(host))
  const connections = connectionsState?.connections
  // The host keeps the defaults for new sessions as they are: a change here is this session's.
  const defaultsLocked = sessionDefaultsLocked(connectionsState)

  // Only a Shuttle session has a team to address, and only its members can be. A saved team can name
  // an agent that is not connected. It will not run, so it is not offered. Until the connections are
  // in, the team shows as saved.
  const activeTeam = connections ? effectiveTeam(team, connections, runsAt.place) : team
  const members = harness === 'shuttle' ? teamMentions(activeTeam, memberNames(sessionTeam)) : []
  const hybrid = members.some((member) => member !== 'worker')
  const activeMention = mention !== null && hybrid && members.includes(mention) ? mention : null
  const offers = composerAffordances(sessionTeam, asking)

  const targets = [...identities.values()].filter((identity) =>
    isSteerable(identity.definitionName, sessionTeam),
  )

  const selectedTarget = targets.find((identity) => identity.threadId === target)

  // The agent whose turn a stop ends: the one whose timeline is open, else the one the session's
  // messages go to.
  const stopThreadId = openThreadId ?? activity.leadThreadId ?? undefined
  const { mutateAsync: stopTurn } = useMutation(api.sessions.stop.mutationOptions())
  const say = useMutation(api.sessions.say.mutationOptions())

  // What the reader sent here before, for bringing one back with the arrow keys.
  const history = useMemo(
    () =>
      feed.items.flatMap((item) =>
        item.kind === 'user' &&
        item.text !== '' &&
        (item.author === undefined || item.author.id === me.id)
          ? [item.text]
          : [],
      ),
    [feed.items, me.id],
  )

  const files = useComposerAttachments(runId)
  const addFiles = files.add

  const composer = useComposer({
    text,
    onTextChange: setText,
    files,
    carries: captured !== '',
    history,
    disabled,
    blocked: gate.blocked,
    onSend,
    working: activity.activity === 'working' && stopThreadId !== undefined,
    onStop:
      offersStop && stopThreadId !== undefined
        ? async () => {
            await stopTurn({ id: runId, threadId: stopThreadId })
          }
        : undefined,
  })

  const { inputRef, focus, setError } = composer

  const mentions = useComposerMentions({
    runId,
    text,
    setText,
    inputRef,
    active: inputFocused && !disabled,
    editable: !disabled,
    agents: (hybrid ? members : []).map((member) => ({
      id: member,
      label: MENTION_LABELS[member],
    })),
    onPickAgent: handTo,
    initialPicks: draft.references.map(pickOf),
  })

  // What is being written is kept as it changes, and forgotten once it is sent or cleared.
  const { picks } = mentions

  useEffect(() => {
    writeDraft(runId, { text, references: picksIn(text, picks).map((pick) => pick.shown) })
  }, [runId, text, picks])

  useImperativeHandle(
    draftRef,
    (): AppendDraft => (note, capture) => {
      if (disabled || (capture?.image !== undefined && !addFiles([capture.image]))) {
        return false
      }

      if (capture === undefined) {
        setText((current) => (current === '' ? note : current + '\n' + note))
      } else {
        setCaptured((current) => (current === '' ? note : current + '\n\n' + note))
      }

      requestAnimationFrame(focus)
      return true
    },
    [disabled, addFiles, focus],
  )

  // Each change below shows at once: it is written to the session's query before the Worker
  // answers, and taken back if the Worker refuses it.
  const reportRefusal = useCallback((cause: Error) => setError(cause.message), [setError])
  const changeHarness = useSetSessionHarness(runId, reportRefusal)
  const changeTeam = useSetSessionTeam(runId, reportRefusal)
  const changeVendorModel = useSetSessionVendorModel(runId, reportRefusal)
  const changeDefaults = useSetSessionDefaults(reportRefusal)

  const changeLlmModel = useMutation(
    api.sessions.llmModel.set.mutationOptions({
      onSuccess: (saved) => {
        queryClient.setQueryData(session.llmModel.queryKey, saved)
      },
      onError: reportRefusal,
    }),
  )

  // The model Shuttle runs on is this browser's preference, kept in its storage, unless the host
  // plugged in its own inference provider for this session. Opening an OpenRouter session tells
  // the session what the browser preference is, once.
  const { mutate: syncLlmModel } = changeLlmModel
  const llmModelResolved = llmModelQuery.isSuccess

  useEffect(() => {
    if (!llmModelResolved || provider !== null || syncedRunId.current === runId) {
      return
    }

    syncedRunId.current = runId

    syncLlmModel({ id: runId, model: readStoredLlmModel() })
  }, [runId, llmModelResolved, provider, syncLlmModel])

  function handTo(id: string | null) {
    setMention(members.find((member) => member === id) ?? null)
  }

  // Agents never block the box: a message can always be written and sent, even while the one before
  // it is still on its way. The one exception is an agent that is not signed in where the session
  // runs, which could only answer with an error.
  //
  // An interrupting message stops what the agent is doing and is read at once. Any other is read at
  // the agent's next step, and can be changed or taken back until then.
  function onSend({ text: written, interrupt }: ComposerSubmission): Promise<void> {
    const typed = written.trim()
    const content = [typed, captured.trim()].filter((part) => part !== '').join('\n\n')
    const sending = files.take()
    const sendingReferences = mentions.take(typed)

    const message =
      activeMention !== null && content !== '' ? `@${activeMention} ${content}` : content

    // A message addressed to an agent is work for it, so it must not be answered as a question.
    const addressed = activeMention !== null || (hybrid && isAddressed(typed, sessionTeam))

    const forceKind = interrupt ? 'correction' : forcedKindOf(sessionTeam, { asking, addressed })

    // A question asked beside the work goes to whoever answers those, not to an agent picked.
    const targetThread = asking && !interrupt ? undefined : selectedTarget?.threadId

    // Asking beside the work is for the one message.
    setAsking(false)
    setCaptured('')

    async function deliver() {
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
    }

    const delivered = outbox.current.then(deliver).then(
      () => releaseAttachments(sending),
      (cause: unknown) => {
        mentions.restore(sendingReferences)

        setCaptured((current) => [captured, current].filter((part) => part !== '').join('\n\n'))

        files.restore(sending)

        throw cause
      },
    )

    // The next message goes whether or not this one did.
    outbox.current = delivered.catch(() => {})

    return delivered
  }

  function setHarness(next: HarnessId) {
    setError(null)

    // Applies from this session's next turn, and to sessions started after this unless the host
    // keeps the defaults as they are.
    changeHarness.mutate({ id: runId, harness: next })

    if (!defaultsLocked) {
      changeDefaults.mutate({ harness: next })
    }
  }

  function setTeam(next: Team) {
    setError(null)
    changeTeam.mutate({ id: runId, team: next })

    if (!defaultsLocked) {
      changeDefaults.mutate({ team: next })
    }
  }

  // A host with one model and no other agents leaves nothing to choose.
  const known = !llmModelQuery.isPending
  const choosesAgent = known && (provider === null || provider.allowOtherHarnesses !== false)

  const agentChoice: ComposerAgentChoice | null = choosesAgent
    ? {
        harness,
        setHarness,
        team: memberNames(sessionTeam).length > 0 ? team : undefined,
        setTeam,
        place: runsAt.place,
        provider,
        unavailable: llmModelQuery.data?.unavailable ?? null,
        refresh: () => void llmModelQuery.refetch(),
      }
    : null

  function modelChoice(): ComposerModelChoice | null {
    if (!known) {
      return null
    }

    if (provider !== null) {
      return provider.models.length > 1 && hostModel !== null
        ? {
            kind: 'host',
            provider,
            model: hostModel.id,
            setModel: (next) => {
              setError(null)
              changeLlmModel.mutate({ id: runId, model: next })
            },
          }
        : null
    }

    return {
      kind: 'agents',
      harness,
      team: activeTeam,
      model,
      setModel: (next) => {
        setModel(next)
        writeStoredLlmModel(next)
        setError(null)
        changeLlmModel.mutate({ id: runId, model: next })
      },
      vendorModels,
      setVendorModel: (agent, choice) => {
        setError(null)
        // Applies from that agent's next turn.
        changeVendorModel.mutate({ id: runId, harness: agent, ...choice })
      },
    }
  }

  const memberOf = (id: Mention): ComposerMember => ({ id, label: MENTION_LABELS[id] })

  return {
    ...composer,
    inputProps: {
      ...mentions.inputProps,
      'aria-label': 'Message the session',
      placeholder:
        selectedTarget === undefined || asking
          ? offers.placeholder
          : `Message ${selectedTarget.label}…`,
      onChange: (event) => mentions.onTextChange(event.target.value, event.target.selectionStart),
      // The menu has the keys first: Enter picks from it while it is open.
      onKeyDown: (event) => {
        mentions.onKeyDown(event)
      },
      onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => {
        // Text copied from a message, or from this box, brings its mentions with it as picks.
        if (event.clipboardData.files.length === 0) {
          mentions.onPaste(event)
        }
      },
      onFocus: () => setInputFocused(true),
      onBlur: () => setInputFocused(false),
    },
    mentions: mentions.menu,
    spans: splitMentions(
      text,
      picks.map((pick) => pick.shown),
    ),
    highlightRef: mentions.highlightRef,
    capture:
      captured === ''
        ? null
        : { text: captured, setText: setCaptured, remove: () => setCaptured('') },
    recipient: {
      lead: leadOf(sessionTeam)?.label ?? 'Lead',
      members: hybrid ? members.map(memberOf) : [],
      member: activeMention === null ? null : memberOf(activeMention),
      handTo,
      agents: targets,
      agent: selectedTarget ?? null,
      aimAt: setTarget,
    },
    aside: offers.askAside ? { asking, setAsking } : null,
    agentName: harnessName(harness),
    holdsUntilRunEnds: holdsUntilRunEnds(sessionTeam),
    signIn:
      gate.blocked && gate.connection !== undefined && runsAt.place !== null
        ? {
            connection: gate.connection,
            place: runsAt.place,
            onSignedIn: gate.reload,
            onMoveToCloud: () => {
              setError(null)
              runsAt.moveToCloud().catch((cause: unknown) => setError(errorMessage(cause)))
            },
          }
        : null,
    agentChoice,
    modelChoice: modelChoice(),
    usage: harness === 'shuttle' && known ? { model, window: hostModel?.contextWindow } : null,
  }
}
