---
'@swirls/shuttle': minor
---

A repository's git store is any git host, not Code Storage by name. Breaking for hosts:

- **`HostPorts.store`** (`StoreAccess`) replaces `HostPorts.codeStorage`, and the sandbox's `STORE` replaces `CODE_STORAGE`. For a repository and a purpose (`read`, `session`, `publish`) a store answers a smart-HTTP remote, the headers that authenticate to it, when they expire, and the refs the purpose may write; it reads a ref's head, a commit, a tree, a file and a diff without a sandbox (`reader`), and publishes a layer's commit (`publish`). `RepoRef.store.repoName` is the host's name for the repository there.
- **`gitRemoteStore(options)`** is a store for any plain smart-HTTP git remote, such as a host's own git at its own domain with its own short-lived tokens. Session work goes under refs the host names (`refs/heads/sessions/<runId>/` by default). With `movesBranches: false` a layer published again on a new base goes to a fresh branch instead of moving one. Reads and publishes run plain git through a `GitRunner` (`sandboxGitRunner(host)` on any sandbox host), or the host's own `reader`.
- **`codeStorageStore(tokens)`** keeps today's Code Storage behaviour on `CodeStorageTokens` (formerly `CodeStorageAccess`); `keyCodeStorageStore(env)` replaces `keyCodeStorageAccess(env)`.
- `ChangeHost.commit` answers the branch it wrote (`ChangeCommitted.branch`); `storeChangeHost` takes a `StoreAccess`.
- **`checkoutRepos(host, repos, { root })`** checks out working copies (URL, auth headers, branch or commit, path, shallow or full, submodules, large files) on any sandbox host. Sessions use it too.
- Git credentials reach git only through a command's environment (`GIT_CONFIG_*` with an `http.<origin>/.extraHeader`, `gitAuthEnv`), never as a `-c` argument, so a sandbox's process list no longer shows a token.
