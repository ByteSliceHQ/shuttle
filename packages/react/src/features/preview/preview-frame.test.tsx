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
