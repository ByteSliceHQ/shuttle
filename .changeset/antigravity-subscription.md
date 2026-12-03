---
'@swirls/shuttle': minor
---

Antigravity, Google's coding agent, joins Codex, Claude Code and Cursor as an agent people sign in to with their own subscription. A session can run on it (`harness: 'antigravity'`), or a Shuttle session's conductor can delegate to it (`delegate_antigravity`, `@antigravity`). The sandbox runs Google's unmodified `agy` CLI in headless print mode; sign-in is the CLI's own Google OAuth flow, where the person opens a link and pastes back the code it shows. Its models are the ones `agy models` lists for the account; when that list cannot be fetched, no models are guessed and the agent's own default is used.

This is a breaking release for hosts that build a `Team` themselves: `Team` gains a required `antigravity` boolean. Team-change events recorded before it are still read.
