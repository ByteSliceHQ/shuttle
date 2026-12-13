import { toCanvas } from 'html-to-image'

import { describe, selectorOf } from './describe'
import { diagnostics } from './diagnostics'
import type { Mark, QuiltEvent } from './index'
import { connect, elementLimit, markLimit, type Ask, type Mode } from './shared'

type Point = [number, number]

/** `[x, y, width, height]`. */
type Box = [number, number, number, number]

interface Pin {
  element: Element
  mark: Mark
  client: Point
  /** Relative to the element, so a mark follows it when the page scrolls or reflows. */
  points: Point[]
}

const maxImageBytes = 12 * 1024 * 1024
/** The tallest area one capture renders, in CSS pixels. */
const maxCaptureHeight = 4000

function pinAt(element: Element, event: PointerEvent, tool: Mark['tool']): Pin {
  const rect = element.getBoundingClientRect()

  return {
    element,
    mark: {
      tool,
      path: location.pathname,
      element: describe(element),
      point: [Math.round(event.clientX + scrollX), Math.round(event.clientY + scrollY)],
    },
    points: [[event.clientX - rect.x, event.clientY - rect.y]],
    client: [Math.round(event.clientX), Math.round(event.clientY)],
  }
}

/** The drawn stroke's bounds in page pixels. */
function extentOf(pin: Pin): Box {
  const rect = pin.element.getBoundingClientRect()
  const xs = pin.points.map(([x]) => x + rect.x + scrollX)
  const ys = pin.points.map(([, y]) => y + rect.y + scrollY)
  const left = Math.min(...xs)
  const top = Math.min(...ys)

  return [
    Math.round(left),
    Math.round(top),
    Math.round(Math.max(...xs) - left),
    Math.round(Math.max(...ys) - top),
  ]
}

function outline(ctx: CanvasRenderingContext2D, rect: DOMRect) {
  ctx.fillStyle = '#7856ff12'
  ctx.strokeStyle = '#7856ff'
  ctx.lineWidth = 2
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
  ctx.strokeRect(rect.x, rect.y, rect.width, rect.height)
}

/** Draws the marks in viewport coordinates. Badges stay inside `area`, also in viewport terms. */
function paint(ctx: CanvasRenderingContext2D, pins: Pin[], area: Box) {
  const [areaX, areaY, areaWidth, areaHeight] = area

  pins.forEach(({ element, mark, points }, i) => {
    const rect = element.getBoundingClientRect()
    const first = points[0]

    if (first === undefined || !element.isConnected || rect.width + rect.height === 0) {
      return
    }

    if (mark.tool === 'draw') {
      ctx.beginPath()
      ctx.lineWidth = 3.5
      ctx.lineCap = ctx.lineJoin = 'round'
      ctx.strokeStyle = '#f43f5e'

      for (const [x, y] of points) {
        ctx.lineTo(rect.x + x, rect.y + y)
      }

      ctx.stroke()
    } else {
      outline(ctx, rect)
    }

    // Keep badges out of the label on small targets. Large containers keep the click point.
    const corner = mark.tool !== 'draw' && rect.height < 100 && rect.width < areaWidth * 0.8
    const left = corner ? rect.right : rect.x + first[0]
    const top = corner ? rect.top : rect.y + first[1]

    if (
      top < areaY - 12 ||
      top > areaY + areaHeight + 12 ||
      left < areaX - 12 ||
      left > areaX + areaWidth + 12
    ) {
      return
    }

    const x = Math.min(areaX + areaWidth - 12, Math.max(areaX + 12, left))
    const y = Math.min(areaY + areaHeight - 12, Math.max(areaY + 12, top))

    ctx.fillStyle = mark.tool === 'draw' ? '#e11d48' : '#6941dc'
    ctx.strokeStyle = 'white'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(x, y, 11, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = 'white'
    ctx.textAlign = 'center'
    ctx.font = 'bold 12px system-ui'
    ctx.fillText(String(i + 1), x, y + 4)
  })
}

/** The page area to capture: the viewport, or one element's box with a margin. */
function regionFor(selector: string | undefined): { box: Box } | { error: string } {
  if (selector === undefined) {
    return { box: [Math.round(scrollX), Math.round(scrollY), innerWidth, innerHeight] }
  }

  let element: Element | null

  try {
    element = document.querySelector(selector)
  } catch {
    return { error: 'Not a valid CSS selector: ' + selector.slice(0, 200) }
  }

  if (element === null) {
    return { error: 'No element matches ' + selector.slice(0, 200) }
  }

  const rect = element.getBoundingClientRect()

  if (rect.width === 0 || rect.height === 0) {
    return { error: 'The element is not rendered: it has no size' }
  }

  const page = document.documentElement
  const x = Math.max(0, Math.floor(rect.x + scrollX - 16))
  const y = Math.max(0, Math.floor(rect.y + scrollY - 16))
  const width = Math.min(Math.ceil(rect.width + 32), Math.max(page.scrollWidth, innerWidth) - x)
  const height = Math.min(Math.ceil(rect.height + 32), maxCaptureHeight)

  return { box: [x, y, Math.max(1, width), Math.max(1, height)] }
}

async function capture(pins: Pin[], overlay: HTMLCanvasElement, region: Box, maxScale: number) {
  const [x, y, width, height] = region
  const scale = Math.max(0.1, Math.min(maxScale, 3000 / Math.max(width, height)))

  // The page is laid out from its top in the clone, so page coordinates place the region.
  const canvas = await toCanvas(document.documentElement, {
    width,
    height,
    pixelRatio: scale,
    style: {
      transform: `translate(${-x}px, ${-y}px)`,
      transformOrigin: 'top left',
      overflow: 'visible',
    },
    filter: (node) =>
      node !== overlay &&
      !(
        node instanceof Element &&
        node.matches('script, head, iframe, [data-quilt-private], input[type=password]')
      ),
    skipFonts: true,
    // An image that does not load would otherwise fail the whole screenshot: it shows empty.
    imagePlaceholder:
      'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  })

  const ctx = canvas.getContext('2d')

  if (ctx === null) {
    throw new Error('No canvas')
  }

  // A browser propagates the body background to the viewport when the root is transparent.
  // SVG foreignObject renders only the body's own box, so fill the rest behind the snapshot.
  ctx.globalCompositeOperation = 'destination-over'

  if (getComputedStyle(document.documentElement).backgroundColor === 'rgba(0, 0, 0, 0)') {
    ctx.fillStyle = getComputedStyle(document.body).backgroundColor
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }

  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.globalCompositeOperation = 'source-over'
  ctx.scale(canvas.width / width, canvas.height / height)
  // Marks are measured in the viewport. Move them to where the region starts.
  ctx.translate(scrollX - x, scrollY - y)
  paint(ctx, pins, [x - scrollX, y - scrollY, width, height])

  const image = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))

  return { image, scale: Math.round((canvas.width / width) * 100) / 100 }
}

/** A message from the host, before its fields are checked one by one. */
interface Message {
  readonly id?: Field
  readonly ask?: Field
  readonly selector?: Field
  readonly limit?: Field
  readonly scale?: Field
}

/** What a field may hold once posted. Anything nested is never read, so it stays opaque. */
interface Nested {
  readonly nested?: never
}

type Field = string | number | boolean | Nested | null | undefined

function isMessage(value: unknown): value is Message {
  return typeof value === 'object' && value !== null
}

function isId(value: Field): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isText(value: Field): value is string {
  return typeof value === 'string' && value !== '' && value.length <= 400
}

function isScale(value: Field): value is number {
  return typeof value === 'number' && value > 0 && value <= 3
}

/** A question from the host, checked by hand: the bridge carries no schema library. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- SAFETY: this is the decoder for the host's messages; every field is checked before it is used.
function readAsk(value: unknown): (Ask & { id: number }) | undefined {
  if (!isMessage(value) || !isId(value.id)) {
    return undefined
  }

  const { id } = value

  switch (isText(value.ask) ? value.ask : '') {
    case 'report':
      return { id, ask: 'report' }
    case 'elements':
      return isText(value.selector)
        ? {
            id,
            ask: 'elements',
            selector: value.selector,
            limit: isId(value.limit) ? Math.min(value.limit, elementLimit) : 3,
          }
        : undefined
    case 'capture':
      return {
        id,
        ask: 'capture',
        selector: isText(value.selector) ? value.selector : undefined,
        scale: isScale(value.scale) ? value.scale : undefined,
      }
    default:
      return undefined
  }
}

function install(origins: string[]) {
  const activity = diagnostics()
  const overlay = document.createElement('canvas')

  overlay.style.cssText =
    'position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;width:100vw!important;height:100vh!important;'

  const ctx = overlay.getContext('2d')
  const pins: Pin[] = []
  const cursor = document.createElement('style')

  cursor.textContent =
    '* { cursor: crosshair !important; touch-action: none !important; user-select: none !important }'

  let mode: Mode = 'browse'
  let hover: Element | null = null
  let stroke: Pin | undefined
  let channel: MessagePort | undefined
  let scheduled = false
  let blockClick = false

  function send(event: QuiltEvent) {
    channel?.postMessage(event, [])
  }

  function redraw() {
    if (scheduled || ctx === null) {
      return
    }

    scheduled = true

    requestAnimationFrame(() => {
      scheduled = false

      if (pins.length === 0 && hover === null && stroke === undefined) {
        overlay.remove()
        return
      }

      if (!overlay.isConnected) {
        document.documentElement.append(overlay)
      }

      const scale = Math.min(devicePixelRatio, 2)

      if (
        overlay.width !== Math.round(innerWidth * scale) ||
        overlay.height !== Math.round(innerHeight * scale)
      ) {
        overlay.width = Math.round(innerWidth * scale)
        overlay.height = Math.round(innerHeight * scale)
      }

      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      ctx.clearRect(0, 0, innerWidth, innerHeight)

      if (hover !== null) {
        const rect = hover.getBoundingClientRect()
        outline(ctx, rect)

        const label =
          hover.localName +
          (hover.id === '' ? '' : '#' + hover.id.slice(0, 26)) +
          '  ' +
          Math.round(rect.width) +
          ' × ' +
          Math.round(rect.height)

        ctx.font = '12px system-ui'
        ctx.textAlign = 'left'
        const width = ctx.measureText(label).width + 16
        const left = Math.max(0, Math.min(rect.left, innerWidth - width))
        const top = rect.top >= 25 ? rect.top - 24 : Math.min(innerHeight - 24, rect.bottom)
        ctx.fillStyle = '#5231b0'
        ctx.fillRect(left, top, width, 24)
        ctx.fillStyle = 'white'
        ctx.fillText(label, left + 8, top + 16)
      }

      paint(ctx, stroke ? [...pins, stroke] : pins, [0, 0, innerWidth, innerHeight])
    })
  }

  function tool(next: Mode) {
    if (next === 'browse') {
      cursor.remove()
    } else if (!cursor.isConnected) {
      document.head.append(cursor)
    }

    mode = next
    hover = null
    stroke = undefined
    redraw()
  }

  function finish(pin: Pin) {
    const mark = pin.mark.tool === 'draw' ? { ...pin.mark, extent: extentOf(pin) } : pin.mark
    pins.push({ ...pin, mark })
    resize.observe(pin.element)
    send({ kind: 'mark', mark, client: pin.client })
    tool(mode === 'draw' && pins.length < markLimit ? 'draw' : 'browse')
  }

  const resize = new ResizeObserver(redraw)

  function resetPins() {
    resize.disconnect()
    pins.length = 0
    tool('browse')
  }

  /** Answers, or says why not: the reason reaches the agent, which can often work around it. */
  async function answerOrFail(question: Ask & { id: number }) {
    try {
      await answer(question)
    } catch (error) {
      const reason =
        error instanceof Error && error.message !== '' ? error.message : 'unknown error'

      send({ kind: 'failure', id: question.id, reason: reason.slice(0, 300) })
    }
  }

  async function answer(question: Ask & { id: number }) {
    const { id } = question

    switch (question.ask) {
      case 'report':
        send({ kind: 'report', id, report: activity.report() })
        return

      case 'elements': {
        let found: NodeListOf<Element>

        try {
          found = document.querySelectorAll(question.selector)
        } catch {
          send({ kind: 'failure', id, reason: 'Not a valid CSS selector' })
          return
        }

        send({
          kind: 'elements',
          id,
          total: found.length,
          elements: Array.from(found).slice(0, question.limit).map(describe),
        })

        return
      }

      case 'capture': {
        const target = regionFor(question.selector)

        if ('error' in target) {
          send({ kind: 'failure', id, reason: target.error })
          return
        }

        const region = target.box
        const maxScale = question.scale ?? Math.min(devicePixelRatio, 2)

        const { image, scale } = await activity.quietly(() =>
          capture([...pins], overlay, region, maxScale),
        )

        if (image === null || image.size === 0 || image.size > maxImageBytes) {
          send({ kind: 'failure', id, reason: 'The screenshot could not be made' })
        } else {
          send({ kind: 'image', id, image, region, scale })
        }

        return
      }
    }
  }

  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    const port = event.ports[0]

    if (
      event.source !== window.parent ||
      !origins.includes(event.origin) ||
      event.data !== connect ||
      !port
    ) {
      return
    }

    channel?.close()
    channel = port
    resetPins()

    port.addEventListener('message', (message: MessageEvent<unknown>) => {
      const command = message.data

      switch (command) {
        case 'comment':
        case 'inspect':
        case 'draw':
        case 'browse':
          tool(command)
          break

        case 'undo': {
          const removed = pins.pop()

          if (removed && !pins.some((pin) => pin.element === removed.element)) {
            resize.unobserve(removed.element)
          }

          redraw()
          break
        }

        case 'clear':
          resetPins()
          activity.clear()
          break

        default: {
          const question = readAsk(command)

          if (question !== undefined) {
            void answerOrFail(question)
          }
        }
      }
    })

    port.start()
    send({ kind: 'ready' })
  })

  window.addEventListener('pagehide', () => send({ kind: 'leave' }))
  window.addEventListener('scroll', redraw, true)
  window.addEventListener('resize', redraw)

  document.addEventListener('pointerleave', () => {
    hover = null
    redraw()
  })

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && mode !== 'browse') {
        event.preventDefault()
        event.stopImmediatePropagation()
        tool('browse')
        send({ kind: 'escape' })
      }
    },
    true,
  )

  window.addEventListener(
    'pointermove',
    (event) => {
      if (stroke !== undefined && stroke.mark.tool === 'draw' && stroke.points.length < 2000) {
        const rect = stroke.element.getBoundingClientRect()
        stroke.points.push([event.clientX - rect.x, event.clientY - rect.y])
        redraw()
      } else if (mode !== 'browse' && event.target instanceof Element && event.target !== hover) {
        hover = event.target
        redraw()
      }
    },
    true,
  )

  window.addEventListener(
    'pointerdown',
    (event) => {
      blockClick = mode !== 'browse'

      if (
        mode === 'browse' ||
        !event.isPrimary ||
        event.button !== 0 ||
        !(event.target instanceof Element)
      ) {
        return
      }

      event.preventDefault()
      event.stopImmediatePropagation()
      const pin = pinAt(event.target, event, mode)
      event.target.setPointerCapture(event.pointerId)
      stroke = pin
      hover = null
      redraw()
    },
    true,
  )

  window.addEventListener('pointercancel', () => tool(mode), true)

  window.addEventListener(
    'pointerup',
    (event) => {
      if (stroke !== undefined && event.isPrimary) {
        event.preventDefault()
        event.stopImmediatePropagation()
        finish(stroke)
      }
    },
    true,
  )

  window.addEventListener(
    'click',
    (event) => {
      if (mode !== 'browse' || blockClick) {
        event.preventDefault()
        event.stopImmediatePropagation()
        blockClick = false
      } else if (event.target instanceof Element && event.isTrusted) {
        activity.click(selectorOf(event.target))
      }
    },
    true,
  )
}

if (window.parent !== window && document.currentScript instanceof HTMLScriptElement) {
  install((document.currentScript.dataset.origins ?? '').split(' '))
}
