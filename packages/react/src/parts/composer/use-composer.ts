import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type RefObject,
} from 'react'

import { recallStep } from './recall'

/** A file that goes with the message being written. */
export interface ComposerFile {
  readonly key: string
  readonly name: string
  /** Its media type. */
  readonly type: string
  readonly size: number
  /** A picture of it, for an image. */
  readonly previewUrl?: string | undefined
  readonly status: 'uploading' | 'ready' | 'error'
  /** Upload progress from 0 to 1. */
  readonly progress: number
  readonly error?: string | undefined
}

/** The files of a message box that takes them, kept by whoever sends them. */
export interface ComposerFiles {
  readonly items: readonly ComposerFile[]
  readonly add: (files: readonly File[]) => void
  readonly remove: (key: string) => void
  /** The kinds the file picker offers, as a file input's `accept`. Left out, any. */
  readonly accept?: string | undefined
  /** There is no room for another. */
  readonly full?: boolean | undefined
  /** Why the last file offered was not taken. */
  readonly rejection?: string | null | undefined
}

/** A message as it was written, for whoever sends it. */
export interface ComposerSubmission {
  readonly text: string
  /** Whether it was sent to interrupt what is going on. */
  readonly interrupt: boolean
}

export interface ComposerOptions {
  /** What is written, kept by the host. Left out with `onTextChange`, the box keeps it itself. */
  readonly text?: string | undefined
  readonly onTextChange?: ((text: string) => void) | undefined
  /** The files that go with the message. Left out, the box takes none. */
  readonly files?: ComposerFiles | undefined
  /** Whether something other than words and files goes with the message, which can then be sent bare. */
  readonly carries?: boolean | undefined
  /** Messages sent before, oldest first, which the arrow keys bring back. */
  readonly history?: readonly string[] | undefined
  /** Nothing can be written. */
  readonly disabled?: boolean | undefined
  /** A message can be written, and not sent yet. */
  readonly blocked?: boolean | undefined
  /**
   * Sends the message. The box is emptied as it goes. Return `false` to leave what is written where it
   * is; a promise that fails brings it back, unless something new was written since, with the reason.
   */
  readonly onSend: (message: ComposerSubmission) => boolean | void | Promise<void>
  /** Whether something is going on that `onStop` ends. */
  readonly working?: boolean | undefined
  readonly onStop?: (() => void | Promise<void>) | undefined
}

/** A message box: what is written, and what can be done with it. `Composer.Root` gives it to the parts. */
export interface ComposerValue {
  readonly text: string
  readonly setText: (text: string) => void
  readonly files: ComposerFiles | undefined
  readonly disabled: boolean
  readonly blocked: boolean
  /** Whether there is anything to send. */
  readonly written: boolean
  /** Whether it can be sent now. */
  readonly sendable: boolean
  /** Whether a message is on its way. Another can be sent meanwhile, unless the host says `blocked`. */
  readonly sending: boolean
  readonly submit: (how?: { readonly interrupt?: boolean }) => void
  readonly working: boolean
  readonly stop: (() => void) | undefined
  readonly stopping: boolean
  /**
   * Whether the button at the end of the box stops rather than sends: something is going on, and there
   * is no message that could be sent instead. `Composer.Stop` and `Composer.Submit` take turns by it.
   */
  readonly stoppable: boolean
  readonly error: string | null
  readonly setError: (error: string | null) => void
  /** Brings an earlier message into the box for an arrow key. True when it used the key. */
  readonly recall: (key: string, box: HTMLTextAreaElement) => boolean
  /** Puts the caret back in the text box. */
  readonly focus: () => void
  readonly inputRef: RefObject<HTMLTextAreaElement | null>
  /** More of the text box's own props, for what whoever keeps the box adds to it. */
  readonly inputProps?: ComponentPropsWithRef<'textarea'> | undefined
}

const NO_HISTORY: readonly string[] = []

const reasonOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

/** Keeps a message box for `Composer.Root`. What it is sent to is the host's. */
export function useComposer({
  text: given,
  onTextChange,
  files,
  carries = false,
  history = NO_HISTORY,
  disabled = false,
  blocked = false,
  onSend,
  working = false,
  onStop,
}: ComposerOptions): ComposerValue {
  const [own, setOwn] = useState('')
  const text = given ?? own
  /** The earlier message the arrows brought in, and how far back it is. Changed, it is a new one. */
  const [recalled, setRecalled] = useState<{ index: number | null; text: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const [underway, setUnderway] = useState(0)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  /** What the box holds now, for a message that comes back after more was written. */
  const latest = useRef(text)

  useEffect(() => {
    latest.current = text
  }, [text])

  const setText = useCallback(
    (next: string) => {
      latest.current = next
      setOwn(next)
      onTextChange?.(next)
    },
    [onTextChange],
  )

  const focus = useCallback(() => inputRef.current?.focus(), [])

  const items = files?.items
  const written = text.trim() !== '' || carries || (items !== undefined && items.length > 0)
  const sendable = written && !disabled && !blocked

  function submit({ interrupt = false }: { readonly interrupt?: boolean } = {}) {
    if (disabled || blocked) {
      return
    }

    if (!written) {
      focus()
      return
    }

    if (items?.some((file) => file.status === 'error') === true) {
      setError('Remove the file that could not be uploaded, or attach it again.')
      return
    }

    setError(null)

    const going = onSend({ text, interrupt })

    if (going === false) {
      return
    }

    setText('')
    focus()

    if (going instanceof Promise) {
      setUnderway((count) => count + 1)

      going
        .catch((cause: unknown) => {
          if (latest.current.trim() === '') {
            setText(text)
          }

          setError(reasonOf(cause))
        })
        .finally(() => setUnderway((count) => count - 1))
    }
  }

  function stop() {
    if (onStop === undefined || stopping) {
      return
    }

    setError(null)

    const ending = onStop()

    if (ending instanceof Promise) {
      setStopping(true)

      ending.catch((cause: unknown) => setError(reasonOf(cause))).finally(() => setStopping(false))
    }
  }

  function recall(key: string, box: HTMLTextAreaElement): boolean {
    const step = recallStep(key, {
      history,
      index: recalled?.text === text ? recalled.index : null,
      text,
      caretStart: box.selectionStart,
      caretEnd: box.selectionEnd,
    })

    if (step === undefined) {
      return false
    }

    setRecalled(step)
    setText(step.text)

    return true
  }

  return {
    text,
    setText,
    files,
    disabled,
    blocked,
    written,
    sendable,
    sending: underway > 0,
    submit,
    working,
    stop: onStop === undefined ? undefined : stop,
    stopping,
    stoppable: onStop !== undefined && (stopping || (working && !sendable)),
    error,
    setError,
    recall,
    focus,
    inputRef,
  }
}
