import { toCanvas } from 'html-to-image'

import { diagnostics } from './diagnostics'
import type { Mark, QuiltEvent } from './index'
import { connect, markLimit, redact, type Mode } from './shared'

const privateContent = 'input, textarea, [contenteditable], [data-quilt-private]'

function selectorOf(element: Element) {
  if (element.closest('[data-quilt-private]') !== null) {
    return '[data-quilt-private]'
  }

  const parts: string[] = []
  let node: Element | null = element

  while (node !== null && parts.length < 6) {
    if (node.id !== '') {
      parts.unshift('#' + CSS.escape(redact(node.id)))
      break
    }

    const testId = node.getAttribute('data-testid')

    if (testId !== null && testId !== '') {
      parts.unshift('[data-testid="' + CSS.escape(redact(testId)) + '"]')
      break
    }

    const parent: Element | null = node.parentElement
    const tag = node.localName
    const siblings = Array.from(parent?.children ?? []).filter((child) => child.localName === tag)

    parts.unshift(
      siblings.length > 1 ? tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')' : tag,
    )

    node = parent
  }

  return parts.join(' > ').slice(0, 400)
}

type Point = [number, number]
interface Pin {
  element: Element
  mark: Mark
  points: Point[]
}

function pinAt(element: Element, event: PointerEvent, tool: Mark['tool']): Pin {
  const rect = element.getBoundingClientRect()
  const style = getComputedStyle(element)

  const text =
    element.closest(privateContent) !== null || element.querySelector(privateContent) !== null
      ? ''
      : (element.getAttribute('aria-label') ??
        element.getAttribute('alt') ??
        (element instanceof HTMLElement ? element.innerText : element.textContent))

  return {
    element,
    mark: {
      tool,
      path: redact(location.pathname),
      selector: selectorOf(element),
      text: redact(text.slice(0, 300)),
      role: redact(element.getAttribute('role') ?? element.localName),
      x: Math.round(event.clientX),
      y: Math.round(event.clientY),
      bounds: [
        Math.round(rect.x),
        Math.round(rect.y),
        Math.round(rect.width),
        Math.round(rect.height),
      ],
      style: redact(
        [
          style.display,
          style.fontSize,
          style.fontWeight,
          style.fontFamily,
          style.color,
          'background ' + style.backgroundColor,
          'padding ' + style.padding,
          'radius ' + style.borderRadius,
        ].join(' · '),
      ),
    },
    points: [[event.clientX - rect.x, event.clientY - rect.y]],
  }
}

function outline(ctx: CanvasRenderingContext2D, rect: DOMRect) {
  ctx.fillStyle = '#7856ff12'
  ctx.strokeStyle = '#7856ff'
  ctx.lineWidth = 2
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
  ctx.strokeRect(rect.x, rect.y, rect.width, rect.height)
}

function paint(ctx: CanvasRenderingContext2D, pins: Pin[]) {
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
    const corner = mark.tool !== 'draw' && rect.height < 100 && rect.width < innerWidth * 0.8
    const left = corner ? rect.right : rect.x + first[0]
    const top = corner ? rect.top : rect.y + first[1]
    const x = Math.min(innerWidth - 12, Math.max(12, left))
    const y = Math.min(innerHeight - 12, Math.max(12, top))

    if (top < -12 || top > innerHeight + 12 || left < -12 || left > innerWidth + 12) {
      return
    }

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

async function capture(pins: Pin[], overlay: HTMLCanvasElement) {
  const canvas = await toCanvas(document.documentElement, {
    width: innerWidth,
    height: innerHeight,
    pixelRatio: Math.min(devicePixelRatio, 2, 3000 / Math.max(innerWidth, innerHeight)),
    style: {
      transform: `translate(${-scrollX}px, ${-scrollY}px)`,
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
  ctx.scale(canvas.width / innerWidth, canvas.height / innerHeight)
  paint(ctx, pins)
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
}

function isCapture(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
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

      paint(ctx, stroke ? [...pins, stroke] : pins)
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
    pins.push(pin)
    resize.observe(pin.element)
    send({ kind: 'mark', mark: pin.mark })
    tool(mode === 'draw' && pins.length < markLimit ? 'draw' : 'browse')
  }

  const resize = new ResizeObserver(redraw)

  function resetPins() {
    resize.disconnect()
    pins.length = 0
    tool('browse')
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
        case 'report':
          send({ kind: 'report', report: activity.report() })
          break
        default:
          // Captures carry a sequence number so a late PNG cannot replace a newer one.
          if (!isCapture(command)) {
            return
          }

          void capture([...pins], overlay)
            .then((image) => {
              if (image === null || image.size === 0 || image.size > 12 * 1024 * 1024) {
                send({ kind: 'failure', id: command })
              } else {
                send({ kind: 'image', id: command, image })
              }
            })
            .catch(() => send({ kind: 'failure', id: command }))

          break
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
