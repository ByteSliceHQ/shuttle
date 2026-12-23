import {
  ArrowUp,
  LoaderCircle,
  MessageCircleQuestion,
  Paperclip,
  Square,
  X,
  Zap,
} from 'lucide-react'
import type { ReactNode } from 'react'

import {
  Composer,
  SessionComposer,
  useSessionComposerState,
  type SessionComposerOptions,
} from '../public'
import { Button, cn, Kbd, Tooltip, TooltipContent, TooltipTrigger } from '../ui'
import { FileChip } from './file-chip'
import { MentionMenu } from './mention-menu'
import { RecipientPill, SteerMenu } from './steer-menu'

/** A button of the box's bottom row: quiet until it is pointed at. */
const ROW_BUTTON =
  'text-icon hover:bg-secondary hover:text-foreground focus-visible:ring-ring/50 ease-snappy inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] transition-[background-color,color,transform] duration-150 outline-none focus-visible:ring-[3px] active:scale-[0.97] disabled:opacity-50'

/** The round button at the end of that row, which sends or stops. */
const ROUND_BUTTON =
  'focus-visible:ring-ring/50 ease-snappy inline-flex size-7 shrink-0 items-center justify-center rounded-full transition-[background-color,opacity,transform] duration-150 outline-none focus-visible:ring-[3px] active:scale-[0.97] disabled:opacity-30'

/** The text box's metrics, which the layer behind it that marks the mentions has to share. */
const TEXT_METRICS =
  'px-3.5 pt-2.5 pb-1 text-[13.5px] leading-[1.45] whitespace-pre-wrap [overflow-wrap:break-word] pointer-coarse:text-[16px]'

/** The key that with Enter interrupts and sends: Cmd on a Mac, Ctrl elsewhere. */
const MOD_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl'

export interface ShuttleComposerProps extends SessionComposerOptions {
  /**
   * What the session works from, shown under the box on the left. Left out, it is the repositories the
   * session started with and the brief. `null` shows nothing there.
   */
  readonly context?: ReactNode
}

/** The message box. Messages go to the open agent while one is, unless the sender picks. */
export function ShuttleComposer({
  context = <SessionComposer.Sources />,
  ...options
}: ShuttleComposerProps) {
  return (
    <SessionComposer.Root {...options}>
      <div className="@container relative z-10 -mt-5 shrink-0">
        <div
          aria-hidden
          className="from-background via-background/85 pointer-events-none absolute inset-x-0 top-0 bottom-0 -z-10 bg-linear-to-t via-65% to-transparent"
        />
        {/* By the width of the pane it is in, not the window's: the box can be in a narrow column. */}
        <div className="mx-auto w-full max-w-[51rem] px-3 pt-5 pb-3 @3xl:px-6">
          <Box />
          <ReadLater />
          <Composer.Error className="text-status-failed mt-2 text-xs" />
          <Choices context={context} />
        </div>
      </div>
    </SessionComposer.Root>
  )
}

function Box() {
  const { recipient } = useSessionComposerState()
  const { member, agent } = recipient

  return (
    <Composer.Form className="border-input bg-card focus-within:border-ring data-[dropping]:border-ring relative rounded-2xl border transition-colors duration-150 data-[disabled]:opacity-60">
      <Composer.DropHint className="bg-card/90 text-foreground pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-2xl text-[13px] font-medium">
        <Paperclip className="size-4" />
        Drop files to attach
      </Composer.DropHint>
      <SessionComposer.SignIn />
      <MentionMenu />
      <Capture />
      <Composer.Files className="flex flex-wrap items-center gap-2 px-3 pt-2.5 pb-0.5">
        {(file, remove) => <FileChip key={file.key} file={file} onRemove={remove} />}
      </Composer.Files>
      <div className="relative">
        <SessionComposer.Highlights
          className={cn(
            TEXT_METRICS,
            '[&_mark]:bg-brand/20 [&_mark]:ring-brand/35 pointer-events-none absolute inset-0 overflow-hidden text-transparent select-none [&_mark]:rounded-[3px] [&_mark]:text-transparent [&_mark]:ring-1',
          )}
        />
        <Composer.Input
          className={cn(
            TEXT_METRICS,
            'text-foreground placeholder:text-placeholder relative block field-sizing-content max-h-[156px] w-full min-w-0 resize-none bg-transparent outline-none',
          )}
        />
      </div>
      <div className="flex min-w-0 items-center justify-between gap-1.5 px-2 pb-2">
        <div className="flex min-w-0 items-center gap-1">
          <Tooltip>
            <Composer.Attach render={<TooltipTrigger />} className={ROW_BUTTON}>
              <Paperclip className="size-3.5" />
            </Composer.Attach>
            <TooltipContent side="top" align="start">
              Attach files, or type @ for files and sessions
            </TooltipContent>
          </Tooltip>
          <SteerMenu />
          {member !== null ? (
            <RecipientPill
              label={`@${member.id}`}
              clearLabel={`Stop addressing ${member.label}`}
              onClear={() => recipient.handTo(null)}
            />
          ) : null}
          <AskAside />
          {agent !== null ? (
            <RecipientPill
              label={agent.label}
              clearLabel={`Reset target from ${agent.label}`}
              onClear={() => recipient.aimAt(null)}
            />
          ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-1">
          <SessionComposer.Usage />
          <InterruptButton />
          <SendOrStop />
        </div>
      </div>
    </Composer.Form>
  )
}

/** What was taken from a page, folded away above what the person writes about it. */
function Capture() {
  const { capture } = useSessionComposerState()

  return capture === null ? null : (
    <div className="bg-secondary mx-3 mt-3 flex items-start gap-2 rounded-lg px-2 py-1 text-xs">
      <details className="min-w-0 flex-1">
        <summary className="cursor-pointer truncate leading-6">
          {capture.text.split('\n', 1)[0]}
        </summary>
        <textarea
          aria-label="Browser context"
          className="bg-background mt-1 max-h-40 w-full rounded p-2 font-mono text-[11px]"
          rows={6}
          value={capture.text}
          onChange={(event) => capture.setText(event.target.value)}
        />
      </details>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Remove browser context"
        onClick={capture.remove}
      >
        <X />
      </Button>
    </div>
  )
}

function AskAside() {
  const { aside } = useSessionComposerState()

  return aside === null ? null : (
    <Tooltip>
      <SessionComposer.Aside
        render={<TooltipTrigger />}
        className={cn(
          ROW_BUTTON,
          aside.asking &&
            'text-route-question w-auto gap-1.5 bg-current/10 px-2 text-[11px] font-medium whitespace-nowrap',
        )}
      >
        <MessageCircleQuestion className="size-3.5 shrink-0" />
        {/* It says what it does only once it is on: that changes the next message. */}
        {aside.asking ? <span>Asking beside the work</span> : null}
      </SessionComposer.Aside>
      <TooltipContent side="top" align="start">
        {aside.asking
          ? 'This message is answered beside the work, which goes on'
          : 'Ask without interrupting: the next message is answered beside the work'}
      </TooltipContent>
    </Tooltip>
  )
}

function InterruptButton() {
  const { working, sendable } = useSessionComposerState()

  // The tooltip goes with its button, or it would be left open with nothing to point at.
  return working && sendable ? (
    <Tooltip>
      <Composer.Interrupt render={<TooltipTrigger />} className={ROW_BUTTON}>
        <Zap className="size-3.5" />
      </Composer.Interrupt>
      <TooltipContent side="top" align="end">
        <span className="inline-flex items-center gap-1">
          Interrupt and send <Kbd>{MOD_KEY}</Kbd>
          <Kbd>↵</Kbd>
        </span>
      </TooltipContent>
    </Tooltip>
  ) : null
}

/** One round button: it stops the work until there is a message to send. */
function SendOrStop() {
  const { stoppable, stopping, working, holdsUntilRunEnds } = useSessionComposerState()

  return stoppable ? (
    <Tooltip key="stop">
      <Composer.Stop
        render={<TooltipTrigger />}
        aria-label={stopping ? 'Stopping' : 'Stop the agent'}
        className={cn(ROUND_BUTTON, 'bg-secondary text-foreground hover:bg-accent')}
      >
        {stopping ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : (
          <Square className="size-2.5 fill-current" />
        )}
      </Composer.Stop>
      <TooltipContent side="top" align="end">
        {stopping ? 'Stopping…' : 'Stop what the agent is doing'}
      </TooltipContent>
    </Tooltip>
  ) : (
    <Tooltip key="send">
      <Composer.Submit
        render={<TooltipTrigger />}
        className={cn(ROUND_BUTTON, 'bg-primary text-primary-foreground')}
      >
        <ArrowUp className="size-3.5" />
      </Composer.Submit>
      <TooltipContent side="top" align="end">
        <span className="inline-flex items-center gap-1">
          {working
            ? holdsUntilRunEnds
              ? 'Send for when the run ends'
              : 'Send for its next step'
            : 'Send'}{' '}
          <Kbd>↵</Kbd>
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

/** Says that a message waits for the run to end, for an agent that reads none before. */
function ReadLater() {
  const { working, holdsUntilRunEnds, text, agentName } = useSessionComposerState()

  return working && holdsUntilRunEnds && text.trim() !== '' ? (
    <p className="text-muted-foreground mt-2 px-1.5 text-xs">
      {agentName} reads a message when its run ends. To have it read now, interrupt and send (
      {MOD_KEY}↵): the run stops and goes on with your message.
    </p>
  ) : null
}

/** What the session works from and runs on, on one line: the model's name is cut before anything wraps. */
function Choices({ context }: { readonly context: ReactNode }) {
  const { agentChoice, modelChoice } = useSessionComposerState()
  const chooses = agentChoice !== null || modelChoice !== null

  // Inset so its first and last icons sit under the box's own first and last buttons.
  return context !== null || chooses ? (
    <div className="mt-1.5 flex items-center justify-between gap-2 px-1.5">
      <div className="flex shrink-0 items-center gap-0.5">{context}</div>
      {chooses ? (
        <div className="flex min-w-0 flex-1 items-center justify-end gap-0.5">
          <SessionComposer.AgentPicker />
          <SessionComposer.ModelPicker />
        </div>
      ) : null}
    </div>
  ) : null
}
