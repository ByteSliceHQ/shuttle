import { describe, expect, test } from 'bun:test'

import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { Composer, useComposer, type ComposerFile, type ComposerOptions } from './index'

const FILE: ComposerFile = {
  key: 'plan',
  name: 'plan.pdf',
  type: 'application/pdf',
  size: 12,
  status: 'ready',
  progress: 1,
}

const filesOf = (items: readonly ComposerFile[], rejection: string | null = null) => ({
  items,
  add: () => {},
  remove: () => {},
  rejection,
})

function Everything({ children, ...options }: Partial<ComposerOptions> & { children?: ReactNode }) {
  const composer = useComposer({ onSend: () => {}, ...options })

  return (
    <Composer.Root composer={composer}>
      <Composer.Form>
        <Composer.DropHint>Drop them</Composer.DropHint>
        <Composer.Files>{(file) => <li key={file.key}>{file.name}</li>}</Composer.Files>
        <Composer.Input />
        <Composer.Attach>Attach</Composer.Attach>
        <Composer.Interrupt>Interrupt</Composer.Interrupt>
        <Composer.Stop>Stop</Composer.Stop>
        <Composer.Submit>Send</Composer.Submit>
      </Composer.Form>
      <Composer.Error />
      {children}
    </Composer.Root>
  )
}

const drawn = (options: Partial<ComposerOptions> = {}) =>
  renderToStaticMarkup(<Everything {...options} />)

/** The send button, as it is drawn. */
const sendButton = (options: Partial<ComposerOptions>) =>
  /<button type="submit"[^>]*>/.exec(drawn(options))?.[0]

const onStop = () => {}

/** A host's own button in the place of the part's. */
function OwnButton() {
  const composer = useComposer({ onSend: () => {}, working: true, text: 'hello' })

  return (
    <Composer.Root composer={composer}>
      <Composer.Submit render={<button data-mine="" />} className="round">
        Go
      </Composer.Submit>
    </Composer.Root>
  )
}

describe('the parts of a message box', () => {
  test('have no look of their own', () => {
    const everything = drawn({ text: 'hello', working: true, files: filesOf([FILE], 'Too large') })

    expect(everything).not.toMatch(/ (class|style)=/)
  })

  test('are not there while they have nothing to do', () => {
    const empty = drawn()

    expect(empty).toContain('<textarea')
    expect(empty).toContain('Send')
    expect(empty).not.toMatch(/Attach|Interrupt|Stop|Drop them|<ul|role="alert"/)
  })

  test('show the files that go with the message, and why one was not taken', () => {
    const attached = drawn({ files: filesOf([FILE], 'Too large') })

    expect(attached).toContain('<li>plan.pdf</li>')
    expect(attached).toContain('<p role="alert">Too large</p>')
  })

  test('send once there is something to send, and it may be a file alone', () => {
    expect(sendButton({})).toContain('disabled')
    expect(sendButton({ text: '  ' })).toContain('disabled')
    expect(sendButton({ text: 'hello' })).not.toContain('disabled')
    expect(sendButton({ files: filesOf([FILE]) })).not.toContain('disabled')
    expect(sendButton({ text: 'hello', blocked: true })).toContain('disabled')
    expect(sendButton({ text: 'hello', disabled: true })).toContain('disabled')
  })

  test('stop in the place of sending, until there is a message that can be sent', () => {
    const idle = drawn({ onStop })
    const working = drawn({ onStop, working: true })
    const written = drawn({ onStop, working: true, text: 'wait' })
    const held = drawn({ onStop, working: true, text: 'wait', blocked: true })

    expect(idle).not.toContain('>Stop<')
    expect(working).toContain('>Stop<')
    expect(working).not.toContain('>Send<')
    expect(written).toContain('>Send<')
    expect(written).toContain('>Interrupt<')
    expect(written).not.toContain('>Stop<')
    expect(held).toContain('>Stop<')
  })

  test("draw a host's own element in their place, with its class and their state", () => {
    const button = renderToStaticMarkup(<OwnButton />)

    expect(button).toContain('data-mine=""')
    expect(button).toContain('class="round"')
    expect(button).toContain('data-working=""')
    expect(button).toContain('type="submit"')
  })
})
