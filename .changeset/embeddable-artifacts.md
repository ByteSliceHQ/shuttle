---
'@swirls/shuttle': minor
---

The Browser artifact is a session's preview, and any artifact can be shown outside a session.

When an agent opens a page with `open_preview`, a Browser tab opens on it by itself and follows when the agent opens another. A browser tab the person pointed somewhere themself is left alone, and one they close stays closed until the next page. A workspace file is read again every few seconds while the session works. The page is not drawn again under a person's marks: it stays as it is while they mark it and says when there is a newer one.

`Shuttle.Artifact` shows one of a session's artifacts on any page under `Shuttle.Provider`, with no `Shuttle.Session`. A `browser` follows the pages the session's agents open. Its `address` is `fixed`, `hidden` or `editable`, and `onSend(text, image?)` hands what a person marked to the host, for a message box or an agent of its own. An artifact type of the host's own is given `send`, `open`, `address` and `empty` beside what it had.

`plan` is an artifact kind of Shuttle's own: the session's steps as a tab, or on any page with `<Shuttle.Artifact id={runId} kind="plan" />`. `planStanding(items)` counts how many are done.

An embedded browser without an address bar keeps its controls beside the preview tools, in one bar over the page.

`focusArtifact` on `Shuttle.Session` brings an artifact forward: the page a link named, or a tab a host's own button shows.

`useRunSteps(runId, limit?)` gives the last few things a session's agents did, each in a few words, live. `previewAddress` and `previewName` are exported from `@swirls/shuttle/react`.

Breaking: `Shuttle.SessionPreview` and `SessionPreviewProps` are gone. Use `<Shuttle.Artifact id={runId} kind="browser" />`; a comment no longer goes to the session by itself, so pass `onSend`.
