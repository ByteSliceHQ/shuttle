---
'@swirls/shuttle': minor
---

Runs on `@swirls/looms` 0.45.0. A host that pins Looms beside Shuttle moves to 0.45.0 with this release.

- What an agent is thinking streams as Looms' own `agent.turn.thinking_delta`, with the same payload. Shuttle's `shuttle.turn.thinking_delta` is gone, so a host that reads it reads the Looms event instead. The finished thought is still `shuttle.turn.thought`.
- A step's worker gets its secrets in the answer to its first call, one fewer call before the step runs.
- `issueRunGrant` can give someone a named view of a run instead of its whole log.
