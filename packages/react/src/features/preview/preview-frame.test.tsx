import { describe, expect, test } from 'bun:test'

import { createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { z } from 'zod'

import { Shuttle, type PreviewFrameHandle } from '../../index'

// These read the frame as it first draws, before any page connects: Quilt's tools appear only
// once the page's bridge says it is ready, which needs a browser.

const src = 'https://preview-1.example.test/pricing'
const send = () => true

function sizeButtons(html: string): string[] {
  return html.match(/<button[^>]*aria-label="(?:Fit|Tablet|Phone)[^"]*"[^>]*>/g) ?? []
}

describe('Shuttle.PreviewFrame', () => {
  test('shows the page in a frame, with its own screen sizes, and no provider', () => {
    const html = renderToStaticMarkup(<Shuttle.PreviewFrame src={src} onSend={send} />)

    expect(html).toContain(`src="${src}"`)
    expect(html).toContain('title="Preview"')
    expect(html).toContain('allow-scripts allow-same-origin')
    expect(html).toContain('Browse only')

    expect(sizeButtons(html).map((tag) => /aria-label="([^"]*)"/.exec(tag)?.[1])).toEqual([
      'Fit',
      'Tablet (768px)',
      'Phone (390px)',
    ])

    expect(sizeButtons(html)[0]).toContain('aria-pressed="true"')
  })

  test('a controlled width hides the sizes and sets the page’s width', () => {
    const html = renderToStaticMarkup(
      <Shuttle.PreviewFrame src={src} onSend={send} width={390} className="rounded-lg" />,
    )

    expect(sizeButtons(html)).toEqual([])
    expect(html).toContain('width:390px')
    expect(html).toContain('rounded-lg')
  })

  test('a controlled width with onWidthChange keeps the sizes, showing the one chosen', () => {
    const html = renderToStaticMarkup(
      <Shuttle.PreviewFrame src={src} onSend={send} width={768} onWidthChange={() => {}} />,
    )

    const pressed = sizeButtons(html).filter((tag) => tag.includes('aria-pressed="true"'))

    expect(pressed.map((tag) => /aria-label="([^"]*)"/.exec(tag)?.[1])).toEqual(['Tablet (768px)'])
  })

  test('puts the host’s toolbar above the page', () => {
    const html = renderToStaticMarkup(
      <Shuttle.PreviewFrame
        src={src}
        onSend={send}
        width={0}
        toolbar={<span id="host-tools">Pricing page</span>}
      />,
    )

    expect(html.indexOf('id="host-tools"')).toBeGreaterThan(-1)
    expect(html.indexOf('id="host-tools"')).toBeLessThan(html.indexOf('<iframe'))
  })

  test('an address that is not a URL is only browsed', () => {
    const html = renderToStaticMarkup(<Shuttle.PreviewFrame src="not a url" onSend={send} />)

    expect(html).toContain('Browse only')
  })

  test('shows an HTML file given inline, with no address and no server', () => {
    const html = renderToStaticMarkup(
      <Shuttle.PreviewFrame
        file={{ name: 'shop/mock.html', html: '<h1>Mock</h1>' }}
        toolbar={<span id="host-tools">Mock</span>}
      />,
    )

    // Quilt is built into the file's page in the browser, so the first draw has no frame yet.
    expect(html).toContain('Starting the page…')
    expect(html).not.toContain('<iframe')
    expect(html).toContain('id="host-tools"')
    expect(sizeButtons(html)).toHaveLength(3)
  })

  test('takes a page or a file, never both, and can be shown with nothing to send to', () => {
    const page = <Shuttle.PreviewFrame src={src} />
    // @ts-expect-error -- a frame shows one page: an address or a file.
    const both = <Shuttle.PreviewFrame src={src} file={{ name: 'a.html', html: '' }} />
    // @ts-expect-error -- and it needs one of them.
    const neither = <Shuttle.PreviewFrame onSend={send} />

    expect(renderToStaticMarkup(page)).toContain(`src="${src}"`)
    expect(both.props).toBeDefined()
    expect(neither.props).toBeDefined()
  })

  test('speaks the host’s own protocol, typed both ways', () => {
    const saved = z.object({ kind: z.literal('saved'), path: z.string() })
    const heard: string[] = []
    const handle = createRef<PreviewFrameHandle<{ kind: 'theme'; dark: boolean }>>()

    const html = renderToStaticMarkup(
      <Shuttle.PreviewFrame
        ref={handle}
        src={src}
        onSend={send}
        messageSchema={saved}
        onMessage={(message, origin) => heard.push(origin + message.path)}
      />,
    )

    expect(html).toContain(`src="${src}"`)
    // Nothing is posted or heard until the page is in a browser.
    expect(handle.current).toBeNull()
    expect(heard).toEqual([])
  })
})
