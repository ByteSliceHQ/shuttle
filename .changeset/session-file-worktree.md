---
'@swirls/shuttle': minor
---

Reading or editing a session's file goes through one check of its path, which also follows links on the machine. A path or link that leaves the session's worktree answers 400. A host with its own `SessionSandboxStub` adds `readWorktreeFile` and `writeWorktreeFile`.
