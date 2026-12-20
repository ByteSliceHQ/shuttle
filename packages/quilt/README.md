# Quilt

Quilt gives an embedded preview an element picker, pinned comments, freehand drawing, viewport PNGs and a short history of browser diagnostics. The preview bridge and host protocol have no React or Shuttle imports. Shuttle supplies the toolbar, context review and composer.

## Try it in Shuttle

Open **Browser** from the artifacts menu and enter a sandbox port, a localhost URL including a route, or an HTML file in the workspace. A file is shown in a sandboxed frame with Quilt inlined by `quiltDocument`, so it needs no preview hosting. The screen size buttons show the page at tablet and phone widths. Browse normally to reproduce the issue. Choose **Inspect** or **Comment** and click a target. Enter pins a comment, Shift+Enter adds a line and Escape cancels. **Draw** stays active across strokes. Undo removes the last mark. The camera opens a screenshot for download or attachment.

Choose **Context** to review the numbered marks and page metrics. Drawings include a screenshot by default. Console, network and clicks are opt-in for each capture. **Add to draft** stages the selected details in an editable section beside the message and starts the normal session upload for any attached image. Inspect the screenshot before adding it. Only **Send** posts the message to the conversation and the selected agent.

A page keeps up to 20 marks, 30 warnings and errors, 30 other console entries, 40 fetch and XHR requests, 20 failed or slow resources and 10 click targets. A repeated entry is counted, not stored again, and totals count everything that was dropped. Clear resets the marks and buffers. A document navigation or reload starts fresh. Unsent browser context and attachments live with the mounted composer. Collaborators see sent messages and images in the session. They do not share a live drawing surface.

## Agents ask for context

The agent can also ask for context itself. Vendor agents in Shuttle have an `inspect_browser` tool. They ask what they need: `summary`, `console` (by level or text), `network` (failed, slow or by text), `element` (layout, styles, text, and the component and source file where a dev build of React, Vue or Svelte records them), `screenshot` (the viewport or one element), or `marks`. The question reaches every browser that has the session open. The first one showing the page answers, and the agent waits up to 20 seconds. The bot button in the toolbar turns agent access off for every preview, and the toolbar says when an agent has read the page. Answers share only finished marks and stay under 16,000 characters.

Another host answers the same questions with `answerBrowserQuery(connection, browserQuerySchema.parse(question), marks, where)`. It returns text and, for a screenshot, a PNG.

## Host a preview

The workspace builds Quilt into the same distribution as Shuttle. Import the browser client from `@swirls/shuttle/quilt` and the prebundled script string `bridge` from `@swirls/shuttle/quilt/bridge`.

1. Serve previews on a separate origin. On Cloudflare Workers or Bun, `quiltPreviews({ bridge, bridgeHash })` from `@swirls/shuttle/quilt/worker` does this: `script(request)` serves the bridge under a content-hashed path, and `instrument(request, response, origins)` adds it before the page's scripts in framed HTML, with `origins` as the trusted parent origins. Elsewhere, serve `bridge` as JavaScript on the preview origin and insert a classic script with a space-separated `data-origins` allowlist. See [the Worker](../../apps/worker/src/index.ts).
2. On iframe load, close the previous connection and call `connectQuilt(frame.contentWindow, previewUrl, receive)` with the expected preview URL. Close the connection on teardown. The child accepts a port only from its immediate parent on the allowlist.
3. After `ready`, call `connection.send('inspect')`, `'comment'`, `'draw'` or `'browse'`. Store each `mark` in order and keep comment text on the host. Mirror `'undo'` and `'clear'` locally. Await `connection.report()` and optionally `connection.capture()`. Both reject when the page fails, leaves or takes longer than 15 seconds. `connection.elements(selector, limit)` describes elements. Review the report and PNG, then call `formatContext(report, marks, {console, network, clicks}, {port, host})` with explicit choices. See [the React adapter](../react/src/features/preview/quilt-view.tsx). A React host can skip these steps: `Shuttle.PreviewFrame` from `@swirls/shuttle/react` is that adapter on its own, for any page on a preview origin.

The page and its messages are untrusted. Quilt validates event shapes and bounds payloads. It removes URL credentials, `data:` and `blob:` URLs, query and fragment parameters, bearer and basic tokens, secret-named values and common token prefixes. What it sends to an agent is fenced and labelled as page data. Positions are in page pixels, so they stay valid after scrolling. The page line gives the scroll offset and pixel ratio. Network events include resource timing and fetch/XHR metadata. Quilt does not read request or response bodies, headers or cookies. Logs, visible content and screenshots can still contain sensitive information. Keep the review step.

External URLs and previews that block the bridge remain browse-only. The PNG uses DOM rendering via html-to-image. Web fonts, complex scrolling, cross-origin assets, video and nested frames may render differently or be omitted. Password fields and elements marked `data-quilt-private` are filtered from the image. Always inspect the rendered result before sharing.

## Development

Run `bun run --cwd packages/quilt build` and `bun run --cwd packages/quilt test` from the repository root. Wrangler regenerates the script when developing the Worker. The browser bundle includes the html-to-image MIT license.
