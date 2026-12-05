---
'@swirls/shuttle': minor
---

Shuttle's app now deletes an organization's Code Storage copy of a GitHub repository, with the work sessions saved there, as soon as none of its folders links the repository: when it is unlinked from its last folder, when its GitHub account is disconnected, when the GitHub App is uninstalled, and when the repository is taken out of what the App may access. For hosts: `@swirls/shuttle/git` adds `deleteCodeStorageRepo(client, repoName)`, and `normalizeWebhook` reads GitHub's `installation_repositories` `removed` delivery as a new kind, `installation.repos.removed`, with the `fullNames` removed, so a host that switches over `NormalizedWebhook` exhaustively has one more kind to handle. `@swirls/shuttle/react` adds `UnlinkRepoDialog` and `unlinkDeletesSavedWork(tree, folderId, repo)` for asking before an unlink that deletes saved work, and the GitHub access panel's disconnect dialog now says when it does.
