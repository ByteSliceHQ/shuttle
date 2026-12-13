import { bridge, bridgeHash } from '@shuttle/quilt/bridge'

/** Named by its content, so a browser keeps it across page loads and fetches a new build at once. */
const bridgePath = `/.well-known/shuttle/quilt.${bridgeHash}.js`

/** A same-origin script keeps a page's charset declaration near the start and works with script-src 'self'. */
export function quiltScript(request: Request): Response | null {
  if (
    request.method !== 'GET' ||
    new URL(request.url).pathname !== bridgePath ||
    request.headers.get('sec-fetch-dest') !== 'script'
  ) {
    return null
  }

  return new Response(bridge, {
    headers: {
      'content-type': 'application/javascript; charset=utf-8',
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'public, max-age=31536000, immutable',
    },
  })
}

/** Only instrument framed HTML served from a session preview. Preserve CSP, upgrades and streaming. */
export function withQuilt(request: Request, response: Response, origins: string[]): Response {
  if (
    request.headers.get('sec-fetch-dest') !== 'iframe' ||
    response.body === null ||
    !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? '') ||
    response.status !== 200 ||
    response.headers.has('content-disposition')
  ) {
    return response
  }

  const allowed = origins.map((origin) => new URL(origin).origin).join(' ')
  const script = `<script src="${bridgePath}" data-origins="${allowed}"></script>`
  let inserted = false

  const rewritten = new HTMLRewriter()
    .on('*', {
      element(element) {
        if (inserted || element.tagName === 'html') {
          return
        }

        inserted = true

        if (element.tagName === 'head') {
          element.prepend(script, { html: true })
        } else {
          element.before(script, { html: true })
        }
      },
    })
    .transform(response)

  rewritten.headers.delete('content-length')
  rewritten.headers.delete('etag')
  rewritten.headers.set('cache-control', 'private, no-store')
  return rewritten
}
