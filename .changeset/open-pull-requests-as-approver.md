---
'@swirls/shuttle': minor
---

A pull request can be opened by the person who approves it. The publish card has an "Open as" choice between them and Shuttle, starting on them when their GitHub account is connected; `GET /sessions/{id}/pull-request/opener` (`api.sessions.pullRequestOpener`) says who they are on GitHub, and the approval's payload carries `openAs: 'you' | 'shuttle'`. A host lets its people open pull requests by supplying the new `githubPeople` port (`GithubPeople`, `tokenOf(userId)`); without it the App opens every pull request, as before. An approval decided by the host's policy is always opened by the App.

Published commits are the App's again: Shuttle no longer sets the approver as a commit's author and committer, so GitHub credits and signs them as the App, and a squash merge of a pull request someone opened is theirs with the App as `Co-authored-by`. `GitEnv.AUTH_DB` is gone with it. `GitAccess.userToken()` and `GITHUB_TOKEN` are no longer tried when the App is refused opening a pull request; they remain a fallback for reading pull requests only.

Once published, the card says the agent proposed the pull request and who opened it ("Opened as @login" or "Opened as Shuttle"), from the new optional `openedBy` login on each pull request of `shuttle.pr.published`.

A publish that failed has a "Try again" button on its card, which asks for a new publish card with the same title and description (`api.sessions.pullRequest`). The note shown to someone with no GitHub account connected links to the host's `github` destination.

The pull request inbox shows every pull request's author, with the App named Shuttle, and marks one from a Shuttle session with an icon whose tooltip names the session; its lane is "From Shuttle", since such a pull request may be opened by a person.
