---
'@swirls/shuttle': minor
---

Disconnecting a person's last coding agent no longer deletes their cloud machine and its disk. It removes the sign-in and stops the machine. Deleting it is its own route, `DELETE /workspace/machine` (`api.connections.deleteMachine`), which has every session on the disk save its work first and keeps the machine, naming the sessions and why, when any of it is not known to be saved. Files git ignores are not saved. Disconnecting also fails when the sign-in could not be removed, where it used to report success. The sandbox's `destroy()` answers `{ outcome: 'deleted' | 'in-use' | 'kept' }`.

A save now holds every local branch, not only the ones named after the session, and a session left on a branch of its own is restored on it. A stash, a commit no branch has, a repository inside the repository, and a merge that is not finished are not saved, and a machine with one is kept.

A session whose machine was deleted, or lost by its provider, now has its last save restored before it works again. It used to start from a fresh worktree, and its next save replaced the saved copy. A save that has not been restored is never replaced.
