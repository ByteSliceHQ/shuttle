/**
 * A page that is a file rather than a server's, made ready for a sandboxed frame: shown with
 * `srcdoc` in an iframe whose sandbox allows scripts and nothing else, so its origin is opaque.
 * Quilt runs before the page's own scripts and connects only to the `origins` given.
 *
 * The page may not reach the network: it loads nothing but what it carries inline, as `data:`
 * and `blob:` URLs. Connect to it with `connectQuilt(frame, null, …)`.
 */
export function quiltDocument(
  html: string,
  { bridge, origins }: { readonly bridge: string; readonly origins: readonly string[] },
): string {
  const policy = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    'media-src data: blob:',
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')

  const allowed = origins
    .map((origin) => new URL(origin).origin)
    .join(' ')
    .replaceAll('"', '')

  return (
    '<!doctype html><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${policy}">` +
    '<meta name="referrer" content="no-referrer">' +
    `<script data-origins="${allowed}">${bridge}</script>` +
    html.replace(/^\s*<!doctype html>/i, '')
  )
}
