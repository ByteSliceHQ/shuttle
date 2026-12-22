---
'@swirls/shuttle': minor
---

A session can build on what lands after it starts, and marks on a page reach a host's message box by themselves.

`refreshHeadlessDefaultBranches(host, runId, acting)`, and `refreshDefaultBranches` on `headlessSessions(host)`, fetch each linked repository's default branch into a session's sandbox as `origin/<branch>`. Agents hold no credential, so a host that lands something while a session is open calls it before it tells the session to merge. It answers `refreshed` and `failed` per repository.

What a session merges from its default branch is no longer counted among its own changes: its changes and its pull requests are measured from the newest commit of the default branch it holds.

`onMarks(marks)` on `Shuttle.Artifact` and `Shuttle.PreviewFrame` is told the marks on a page as the person makes them: the message they would be, how many there are, the image of a drawing once it is captured, and a `clear` to call once they are sent. It is told null when none are left. An artifact type of the host's own is given `onMarks` too.
