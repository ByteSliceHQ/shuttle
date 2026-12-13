/**
 * Serving Quilt on a host's preview origins, for a host on Cloudflare Workers or Bun (it uses
 * `HTMLRewriter`). Pass the bundle from `@swirls/shuttle/quilt/bridge`:
 *
 *   const quilt = quiltPreviews({ bridge, bridgeHash })
 *   return quilt.script(request) ?? quilt.instrument(request, await proxy(request), webOrigins)
 */

/** The bridge script and the hash it is named by, as `@swirls/shuttle/quilt/bridge` exports them. */
export interface QuiltBundle {
  readonly bridge: string
  readonly bridgeHash: string
}

export interface QuiltPreviews {
  /** The bridge script, when `request` asks for it; null for any other request. */
  script(request: Request): Response | null
  /**
   * Framed HTML from a session preview with the bridge added before the page's own scripts, for
   * the parent `origins` given. Anything else is returned as it is.
   */
  instrument(request: Request, response: Response, origins: readonly string[]): Response
}

export function quiltPreviews({ bridge, bridgeHash }: QuiltBundle): QuiltPreviews {
  /** Named by its content, so a browser keeps it across page loads and fetches a new build at once. */
  const bridgePath = `/.well-known/shuttle/quilt.${bridgeHash}.js`

  return {
    // A same-origin script keeps a page's charset declaration near the start and works with
    // script-src 'self'.
    script(request) {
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
    },

    // Only framed HTML served from a session preview. CSP, upgrades and streaming are kept.
    instrument(request, response, origins) {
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
    },
  }
}
