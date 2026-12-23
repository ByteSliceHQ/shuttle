import { cn } from '../../lib/cn'
import { agentRole, type AgentIdentity } from './agents'

/** An agent's icon on a tile of its colour, beside what it says. */
export function AgentAvatar({
  identity,
  threadId,
  className,
}: {
  identity?: AgentIdentity
  threadId: string
  className?: string
}) {
  const role = identity?.role ?? agentRole(undefined)
  const Icon = role.icon

  return (
    <span
      className={cn(
        'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-current/10 ring-1 ring-current/15 ring-inset',
        role.tone,
        className,
      )}
      title={threadId}
    >
      <Icon className="size-3.5" />
    </span>
  )
}
