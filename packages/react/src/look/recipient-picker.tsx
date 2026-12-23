import { SlidersHorizontal, Target, X } from 'lucide-react'
import { useState } from 'react'

import { useSessionComposerState } from '../public'
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../ui'

/** The choice that leaves it to the session. */
const AUTO = 'auto'

/**
 * Who the message is for: a member to hand it to, or an agent at work to aim it at, and whoever was
 * chosen. Not there while there is nobody but the lead.
 */
export function RecipientPicker() {
  const { recipient } = useSessionComposerState()
  const { member, agent } = recipient

  return (
    <>
      <RecipientMenu />
      {member !== null ? (
        <RecipientPill
          label={`@${member.id}`}
          clearLabel={`Stop addressing ${member.label}`}
          onClear={() => recipient.handTo(null)}
        />
      ) : null}
      {agent !== null ? (
        <RecipientPill
          label={agent.label}
          clearLabel={`Reset target from ${agent.label}`}
          onClear={() => recipient.aimAt(null)}
        />
      ) : null}
    </>
  )
}

function RecipientMenu() {
  const { recipient, disabled } = useSessionComposerState()
  const { lead, members, member, agents, agent } = recipient
  const [open, setOpen] = useState(false)

  // With nobody but the lead to aim a message at, there is nothing to steer.
  if (members.length === 0 && agents.length < 2) {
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
              member !== null || agent !== null ? 'text-foreground' : 'text-muted-foreground',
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
        {members.length > 0 ? (
          <>
            <DropdownMenuLabel>Hand to</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={member?.id ?? AUTO}
              onValueChange={(next) => recipient.handTo(next === AUTO ? null : next)}
            >
              <DropdownMenuRadioItem
                value={AUTO}
                description={`The ${lead.toLowerCase()} picks who does it`}
              >
                <span>{lead} decides</span>
              </DropdownMenuRadioItem>
              {members.map(({ id, label }) => (
                <DropdownMenuRadioItem
                  key={id}
                  value={id}
                  description={`Sent as @${id} for the ${lead.toLowerCase()} to pass on`}
                >
                  <span>{label}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        ) : null}

        {agents.length > 0 ? (
          <>
            {members.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel>Target agent</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={agent?.threadId ?? AUTO}
              onValueChange={(next) => recipient.aimAt(next === AUTO ? null : next)}
            >
              <DropdownMenuRadioItem value={AUTO} description="Session picks the recipient">
                <Target className="text-muted-foreground size-3 shrink-0" />
                <span>Any agent</span>
              </DropdownMenuRadioItem>
              {agents.map((identity) => (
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

/** Who was chosen, with a way to take it back. */
function RecipientPill({
  label,
  clearLabel,
  onClear,
}: {
  label: string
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
      <Target className="size-3 shrink-0 opacity-75" />
      <span className="truncate">{label}</span>
      <X className="text-muted-foreground size-3 shrink-0" />
    </button>
  )
}
