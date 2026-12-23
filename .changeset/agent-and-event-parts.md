---
'@swirls/shuttle': minor
---

A session's agents and its event history come in parts with no look of their own. `Agents` has the rows, folding, what each agent does and the way to stop it, for a tree, a flat list or cards. `Events` has the list that follows the newest, the search and the filter, whose events they are, and the details of one. Given `events`, `Events.Root` shows a log that is of no session. `useAgents()` and `useEvents()` have what they know. See `docs/parts.md`.

`Shuttle.Agents` and `Shuttle.Events` are made from them and work as they did. These are no longer exported by themselves:

- `SessionAgents` and `SessionEvents` are `Shuttle.Agents` and `Shuttle.Events`.
- `EventRow` is `Shuttle.EventRow`, inside an `Events.Root`. It takes the whole `event` and no longer `selected`, `onSelectSeq`, `startedAt`, `timeMode` or `threadLabel`: the root has the picked event, and takes `startedAt` and `labelFor`.
- `EventInspector` is `Shuttle.EventDetail`, inside the same root. It shows the picked event, so it takes only a `className`.
