---
'@swirls/shuttle': minor
---

A session's header and its browser can be put together from parts, so a page can lay them out in its own way. `Header` has the title, the trail out of an agent's timeline, the status, the pull requests, the menu and the rest. `Browser` has the address, the page's width, the Comment button and the page itself, anywhere inside `Browser.Root`. `useBrowser()` and `useSessionPulls()` have what they know. See `docs/parts.md`.

- `Shuttle.SessionHeader` no longer takes `title`, `events` or `shortcuts`. Put a header together from `Header`'s parts instead, or give `menu` to change only its menu.
- `Shuttle.SessionLayout` no longer takes `title`. It takes `header`: what stands in the header's place, or `null` for none.
- `Shuttle.Artifact` and the `render` of an artifact type no longer take `address`, and the `ArtifactAddress` type is gone. They take `toolbar`. `address="editable"` is now `toolbar={<Shuttle.BrowserBar />}` with `empty={<Browser.Start />}`, `address="hidden"` is `toolbar={<Shuttle.PageBar name={null} />}`, and `address="fixed"` is what you get when you leave it out. `toolbar={null}` is no bar.
- `SessionHeader`, `SessionLayout` and `SessionArtifacts` are no longer exported by themselves. Use `Shuttle.SessionHeader`, `Shuttle.SessionLayout` and `Shuttle.Artifacts`.
