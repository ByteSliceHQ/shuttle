---
'@swirls/shuttle': minor
---

`normalizeWebhook` now reads GitHub's `installation_repositories` `removed` delivery as a new kind, `installation.repos.removed`, with the `fullNames` taken out of the App's access. A host that switches over `NormalizedWebhook` exhaustively has one more kind to handle. New exports for a host that deletes its Code Storage copy of a repository when its last link goes: `deleteCodeStorageRepo(client, repoName)`, and `UnlinkRepoDialog` with `unlinkDeletesSavedWork(tree, folderId, repo)` to ask before an unlink that deletes saved session work. The GitHub access panel's disconnect dialog says when disconnecting deletes it.
