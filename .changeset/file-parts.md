---
'@swirls/shuttle': minor
---

A session's files can be put together from parts. `Files` has the repositories, the pull requests, what is compared, the list and the files open, and `OpenFile` has the file being read: how it is shown, editing it, and saving. `useFiles()`, `useFilesHistory()`, `useFilesSource()` and `useOpenFile()` have what they know. Give an arrangement of them to `Shuttle.Artifact` or `Artifacts.Panel` as `files`. See `docs/parts.md`.

- `Shuttle.Workspace` is Shuttle's own arrangement, and what `Shuttle.Artifact` shows unless given another.
- `Artifacts.Panel` with no `files` shows them with no look at all. Give it `files={<Shuttle.Workspace />}` for Shuttle's.
- The `render` of an artifact type is given `files`.
