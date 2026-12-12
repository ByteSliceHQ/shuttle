---
'@swirls/shuttle': minor
---

Sessions and folders can be restored after archiving, and archiving preserves the session's saved scratch work. The shell can search sessions by title, brief, folder or repository and filter working sessions or those needing attention. The active session stays visible in a folder's preview.

Session headers offer a worktree inspector with the actual branch, commit, uncommitted state and saved snapshot status. Closed artifact tabs can be reopened, and refused tab changes roll back with a visible error. Blocked browser storage no longer prevents the sidebar or session history from working.

A compact agent picker opens when the agent tree cannot dock. Selecting a timeline reveals the agent through collapsed ancestors. Watched sessions suppress agent stops, interactive terminals, workspace edits and review submission. Custom artifact renderers receive the optional `readOnly` flag.

Upgrade the engine before the React parts to serve `POST /sessions/{id}/restore` and the `workspace/restoreFolder` signal. Workspace event consumers must handle `workspace.session.restored` and `workspace.folder.restored`. Restoring an older archive cannot recover scratch work an earlier engine already deleted.
