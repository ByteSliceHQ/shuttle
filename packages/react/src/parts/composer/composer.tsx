import { createContext, useContext, useRef, useState, type DragEvent, type ReactNode } from 'react'

import { mergeProps, useRender, type PartProps } from '../part'
import type { ComposerFile, ComposerValue } from './use-composer'

const ComposerContext = createContext<ComposerValue | null>(null)
const FilePickingContext = createContext<FilePicking | null>(null)

/** Files on their way into the box: held over it, or being chosen from the computer. */
interface FilePicking {
  readonly dropping: boolean
  readonly enter: () => void
  readonly leave: () => void
  readonly drop: () => void
  readonly choose: () => void
}

/** The message box of the nearest `Composer.Root`, for a part of the host's own. */
export function useComposerState(): ComposerValue {
  const composer = useContext(ComposerContext)

  if (composer === null) {
    throw new Error('Composer parts must be used inside <Composer.Root>')
  }

  return composer
}

function useFilePicking(): FilePicking {
  const picking = useContext(FilePickingContext)

  if (picking === null) {
    throw new Error('Composer parts must be used inside <Composer.Root>')
  }

  return picking
}

/** Gives a message box to the parts inside. It draws nothing, so what is said under the box can be in it. */
function Root({
  composer,
  children,
}: {
  readonly composer: ComposerValue
  readonly children?: ReactNode
}) {
  const { files, focus } = composer
  /** Counts drag enters and leaves, which fire for every element the pointer crosses. */
  const [depth, setDepth] = useState(0)
  /** Kept for as long as the picker is open: a browser may otherwise let go of it. */
  const picker = useRef<HTMLInputElement | null>(null)

  const picking: FilePicking = {
    dropping: depth > 0,
    enter: () => setDepth((current) => current + 1),
    leave: () => setDepth((current) => Math.max(0, current - 1)),
    drop: () => setDepth(0),
    choose: () => {
      const input = document.createElement('input')

      input.type = 'file'
      input.multiple = true
      input.accept = files?.accept ?? ''

      input.addEventListener('change', () => {
        files?.add([...(input.files ?? [])])
        focus()
      })

      picker.current = input
      input.click()
    },
  }

  return (
    <ComposerContext value={composer}>
      <FilePickingContext value={picking}>{children}</FilePickingContext>
    </ComposerContext>
  )
}

/** Whether a drag is of files, and not of text or a tab being reordered. */
function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer.types.includes('Files')
}

type FormState = {
  /** Files are held over it. */
  readonly dropping: boolean
  readonly disabled: boolean
  readonly working: boolean
}

/** The box itself: a form that sends, and takes files dropped on it. */
function Form({ render, ...props }: PartProps<'form', FormState>) {
  const { files, disabled, working, submit, focus } = useComposerState()
  const { dropping, enter, leave, drop } = useFilePicking()
  const takes = files !== undefined && !disabled

  return useRender<FormState, HTMLFormElement>({
    defaultTagName: 'form',
    render,
    state: { dropping, disabled, working },
    props: mergeProps<'form'>(
      {
        onSubmit: (event) => {
          event.preventDefault()
          submit()
        },
        onDragEnter: (event) => {
          if (takes && carriesFiles(event)) {
            event.preventDefault()
            enter()
          }
        },
        onDragOver: (event) => {
          // Without this the browser opens a dropped file in place of the page.
          if (carriesFiles(event)) {
            event.preventDefault()
          }
        },
        onDragLeave: (event) => {
          if (carriesFiles(event)) {
            leave()
          }
        },
        onDrop: (event) => {
          if (!carriesFiles(event)) {
            return
          }

          event.preventDefault()
          drop()

          if (takes) {
            files.add([...event.dataTransfer.files])
            focus()
          }
        },
      },
      props,
    ),
  })
}

/** Says that a file let go here is attached. There only while one is held over the box. */
function DropHint({ render, ...props }: PartProps<'div'>) {
  return useRender({
    defaultTagName: 'div',
    render,
    enabled: useFilePicking().dropping,
    props,
  })
}

/** The text box. Enter sends, Shift and Enter is a new line, and the arrows bring back what was sent. */
function Input({ render, ...props }: PartProps<'textarea'>) {
  const composer = useComposerState()
  const { text, setText, files, disabled, submit, recall, inputRef, inputProps } = composer

  return useRender({
    defaultTagName: 'textarea',
    render,
    ref: inputRef,
    props: mergeProps<'textarea'>(
      {
        rows: 1,
        value: text,
        disabled,
        'aria-label': 'Message',
        onChange: (event) => setText(event.target.value),
        onKeyDown: (event) => {
          // Whoever else reads the keys had the first look at it.
          if (event.defaultPrevented) {
            return
          }

          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            // Cmd or Ctrl with Enter interrupts what is going on and sends.
            submit({ interrupt: event.metaKey || event.ctrlKey })

            return
          }

          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
            return
          }

          if (recall(event.key, event.currentTarget)) {
            event.preventDefault()
          }
        },
        onPaste: (event) => {
          const pasted = [...event.clipboardData.files]

          // A screenshot or a copied file is attached.
          if (!event.defaultPrevented && files !== undefined && pasted.length > 0) {
            event.preventDefault()
            files.add(pasted)
          }
        },
      },
      inputProps,
      props,
    ),
  })
}

/** The files that go with the message, drawn by the function given. Not there while there are none. */
function Files({
  render,
  children,
  ...props
}: Omit<PartProps<'ul'>, 'children'> & {
  readonly children: (file: ComposerFile, remove: () => void) => ReactNode
}) {
  const { files } = useComposerState()
  const items = files?.items ?? []

  return useRender({
    defaultTagName: 'ul',
    render,
    enabled: items.length > 0,
    props: mergeProps<'ul'>(
      {
        'aria-label': 'Attached files',
        children: items.map((file) => children(file, () => files?.remove(file.key))),
      },
      props,
    ),
  })
}

/** Chooses files from the computer. Not there for a box that takes none. */
function Attach({ render, ...props }: PartProps<'button'>) {
  const { files, disabled } = useComposerState()
  const { choose } = useFilePicking()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: files !== undefined,
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': 'Attach files',
        disabled: disabled || files?.full === true,
        onClick: choose,
      },
      props,
    ),
  })
}

type SubmitState = {
  readonly working: boolean
  /** A message is on its way. */
  readonly sending: boolean
}

/** Sends. It gives its place to `Composer.Stop` while there is something to stop and nothing to send. */
function Submit({ render, ...props }: PartProps<'button', SubmitState>) {
  const { sendable, stoppable, working, sending } = useComposerState()

  return useRender<SubmitState, HTMLButtonElement, boolean>({
    defaultTagName: 'button',
    render,
    enabled: !stoppable,
    state: { working, sending },
    props: mergeProps<'button'>(
      { type: 'submit', 'aria-label': 'Send message', disabled: !sendable },
      props,
    ),
  })
}

type StopState = {
  readonly stopping: boolean
}

/** Ends what is going on. In `Composer.Submit`'s place, while there is nothing that could be sent. */
function Stop({ render, ...props }: PartProps<'button', StopState>) {
  const { stop, stopping, stoppable } = useComposerState()

  return useRender<StopState, HTMLButtonElement, boolean>({
    defaultTagName: 'button',
    render,
    enabled: stoppable,
    state: { stopping },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': stopping ? 'Stopping' : 'Stop',
        disabled: stopping,
        onClick: () => stop?.(),
      },
      props,
    ),
  })
}

/** Sends at once, ending what is going on. There while something is, and there is a message to send. */
function Interrupt({ render, ...props }: PartProps<'button'>) {
  const { working, sendable, submit } = useComposerState()

  return useRender({
    defaultTagName: 'button',
    render,
    enabled: working && sendable,
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': 'Interrupt and send',
        onClick: () => submit({ interrupt: true }),
      },
      props,
    ),
  })
}

/** Why the message did not go, or a file was not taken. Not there while nothing went wrong. */
function Problem({ render, ...props }: PartProps<'p'>) {
  const { error, files } = useComposerState()
  const said = error ?? files?.rejection ?? null

  return useRender({
    defaultTagName: 'p',
    render,
    enabled: said !== null,
    props: mergeProps<'p'>({ role: 'alert', children: said }, props),
  })
}

/**
 * A message box, in parts with no look of their own:
 *
 *     <Composer.Root composer={useComposer({ onSend })}>
 *       <Composer.Form className="my-box">
 *         <Composer.Input placeholder="Reply…" />
 *         <Composer.Submit render={<MyButton />}>Send</Composer.Submit>
 *       </Composer.Form>
 *       <Composer.Error />
 *     </Composer.Root>
 */
export const Composer = {
  Root,
  Form,
  DropHint,
  Input,
  Files,
  Attach,
  Submit,
  Stop,
  Interrupt,
  Error: Problem,
}
