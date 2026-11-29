---
'@swirls/shuttle': minor
---

GitHub accounts are now managed in one place. `GithubAccessPanel` (with `githubAccessQuery`) lists the accounts an organization is connected to, links to each one's repository access on GitHub, connects one more from those the viewer can access, disconnects one, offers GitHub's install page to connect another, says when the GitHub App is private and can go on one account only, and shows which GitHub user the viewer acts as. The API gains `github.access`, `github.connect` and `github.disconnect`.

There is a new destination, `{ page: 'github' }`, which a host's `ShuttleRouter` has to place. The sidebar's GitHub footer and the Link repositories dialog now lead there, and the "Add GitHub organization" links are gone.

A GitHub account or a repository that was removed can be added again: the workspace run used to ignore the second time.
