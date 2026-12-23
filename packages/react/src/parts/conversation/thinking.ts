import { useConversation } from './context'

/** What an agent thought, and whether the reader has it open. */
export interface Thinking {
  readonly text: string
  /** How long it took. Undefined while it goes on, and where that was not recorded. */
  readonly durationMs: number | undefined
  /** Whether the agent is thinking it now. */
  readonly active: boolean
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
}

/**
 * A thought of an agent's in one of its turns, and whether the reader has it open. For one that
 * is not a message's: a question's (`item.thought`), or a turn that came to nothing else.
 */
export function useThought(
  threadId: string,
  thought:
    | {
        readonly text: string
        readonly turn: number
        readonly durationMs?: number | undefined
        readonly active?: boolean
      }
    | undefined,
): Thinking | null {
  const { folds } = useConversation()

  if (thought === undefined) {
    return null
  }

  const key = `${threadId}:${thought.turn}`

  return {
    text: thought.text.trim(),
    durationMs: thought.durationMs,
    active: thought.active === true,
    open: folds.isOpen(key),
    setOpen: (open) => folds.setOpen(key, open),
  }
}
