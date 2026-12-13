# Quilt

Quilt gives an embedded preview an element picker, pinned comments, freehand drawing, viewport PNGs and a short history of browser diagnostics. The preview bridge and host protocol have no React or Shuttle imports. Shuttle supplies the toolbar, context review and composer.

## Try it in Shuttle

Open **Browser** from the artifacts menu and enter a sandbox port or a localhost URL including a route. Browse normally to reproduce the issue. Choose **Inspect** or **Comment** and click a target. Enter pins a comment, Shift+Enter adds a line and Escape cancels. **Draw** stays active across strokes. Undo removes the last mark. The camera opens a screenshot for download or attachment.

Choose **Context** to review the numbered marks and page metrics. Drawings include a screenshot by default. Console, network and clicks are opt-in for each capture. **Add to draft** stages the selected details in an editable section beside the message and starts the normal session upload for any attached image. Inspect the screenshot before adding it. Only **Send** posts the message to the conversation and the selected agent.

A page keeps up to 20 marks, 20 console entries, 20 recent network entries and 10 click targets. Clear resets the marks and buffers. A document navigation or reload starts fresh. Unsent browser context and attachments live with the mounted composer. Collaborators see sent messages and images in the session. They do not share a live drawing surface.

## Host a preview

The workspace builds Quilt into the same distribution as Shuttle. Import the browser client from `@swirls/shuttle/quilt` and the prebundled script string `bridge` from `@swirls/shuttle/quilt/bridge`.

1. Serve previews on a separate origin. Serve `bridge` as JavaScript on that origin and insert a classic script before app scripts in framed HTML. Set its `data-origins` to a space-separated allowlist of trusted parent origins from host configuration. See [the Worker adapter](../../apps/worker/src/quilt.ts).
2. On iframe load, close the previous connection and call `connectQuilt(frame.contentWindow, previewUrl, receive)` with the expected preview URL. Close the connection on teardown. The child accepts a port only from its immediate parent on the allowlist.
3. After `ready`, call `connection.send('inspect')`, `'comment'`, `'draw'` or `'browse'`. Store each `mark` in order and keep comment text on the host. Mirror `'undo'` and `'clear'` locally. Request a `'report'` and optionally a `'capture'`. Review the report and PNG, then call `formatContext(report, marks, {console, network, clicks}, port)` with explicit choices. See [the React adapter](../react/src/features/artifacts/quilt-frame.tsx).

The page and its messages are untrusted. Quilt validates event shapes, bounds payloads and filters common secrets and query strings. Network events include resource timing and fetch/XHR metadata. Quilt does not read request or response bodies, headers or cookies. Logs, visible content and screenshots can still contain sensitive information. Keep the review step.

External URLs and previews that block the bridge remain browse-only. The PNG uses DOM rendering via html-to-image. Web fonts, complex scrolling, cross-origin assets, video and nested frames may render differently or be omitted. Password fields and elements marked `data-quilt-private` are filtered from the image. Always inspect the rendered result before sharing.

## Development

Run `bun run --cwd packages/quilt build` and `bun run --cwd packages/quilt test` from the repository root. Wrangler regenerates the script when developing the Worker. The browser bundle includes the html-to-image MIT license.
