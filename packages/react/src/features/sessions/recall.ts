/**
 * Bringing back a message already sent, with the arrow keys, the way a shell brings back a
 * command: Up in an empty box shows the last one, Up again the one before, Down comes forward
 * and ends at the empty box. Once the reader changes the text the arrows move the caret again.
 */

export interface RecallState {
  /** Messages the reader sent, oldest first. */
  readonly history: readonly string[]
  /** How far back the box is showing: 0 is the last message. Null when it shows none of them. */
  readonly index: number | null
  readonly text: string
  readonly caretStart: number
  readonly caretEnd: number
}

export interface Recalled {
  readonly index: number | null
  readonly text: string
}

/**
 * What an arrow key brings into the box, or undefined when the key is the caret's: the box
 * holds something the reader wrote, or the caret has a line to move to first.
 */
export function recallStep(key: string, state: RecallState): Recalled | undefined {
  const { history, index, text, caretStart, caretEnd } = state

  if (key === 'ArrowUp') {
    const older = index === null ? 0 : index + 1
    const entry = history.at(-1 - older)

    // Only from an empty box, or from a recalled message with the caret on its first line.
    if (
      entry === undefined ||
      older >= history.length ||
      (index === null && text !== '') ||
      text.slice(0, caretStart).includes('\n')
    ) {
      return undefined
    }

    return { index: older, text: entry }
  }

  if (key === 'ArrowDown' && index !== null) {
    if (text.slice(caretEnd).includes('\n')) {
      return undefined
    }

    const newer = index - 1

    return newer < 0
      ? { index: null, text: '' }
      : { index: newer, text: history.at(-1 - newer) ?? '' }
  }

  return undefined
}
