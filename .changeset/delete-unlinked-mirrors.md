---
'@swirls/shuttle': minor
---

`normalizeWebhook` now reads GitHub's `installation_repositories` `removed` delivery as a new kind, `installation.repos.removed`, with the `fullNames` taken out of the App's access. A host that switches over `NormalizedWebhook` exhaustively has one more kind to handle. `@swirls/shuttle/git` adds `deleteCodeStorageRepo(client, repoName)`, for a host that deletes its Code Storage copy of a repository when it stops linking it. The GitHub access panel's disconnect dialog says when disconnecting deletes the work sessions saved.
