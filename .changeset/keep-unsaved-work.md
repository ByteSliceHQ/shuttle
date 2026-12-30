---
'@swirls/shuttle': minor
---

Disconnecting a person's last coding agent no longer deletes their cloud machine and its disk. It removes the sign-in and stops the machine. Deleting it is its own route, `DELETE /workspace/machine` (`api.connections.deleteMachine`), which has every session on the disk save its work first and keeps the machine, naming the sessions or repositories and why, when any of it is not known to be saved. Files git ignores are not saved. Disconnecting also fails when the sign-in could not be removed, where it used to report success. The sandbox's `destroy()` answers `{ outcome: 'deleted' | 'in-use' | 'kept' }`.

A save holds the branches named after the session and the one it has checked out, and a session left on a branch of its own is restored on it. A machine with anything else is kept: a commit no save holds, wherever it is, a stash, a tag, changes in another worktree, a repository inside the repository with work of its own, or a merge that is not finished. Commits you amended, or that a rebase replaced or dropped, do not keep it once nothing else leads to them. The answer has the ids of the commits and stashes, and the docs say how to save them. Renaming a branch of the session no longer stops later saves, nor does a store that refuses to remove a branch, and a save runs no hook and pushes nothing but the session's own refs, whatever the repository is set to.

A session whose machine was deleted, or lost by its provider, now has its last save restored before it works again. It used to start from a fresh worktree, and its next save replaced the saved copy. A save that has not been restored is never replaced. Saves are kept in the store as before, so the version before this one can restore them.
