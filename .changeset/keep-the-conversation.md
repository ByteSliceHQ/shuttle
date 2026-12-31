---
'@swirls/shuttle': minor
---

A session on a vendor agent keeps what people said to it.

- A message sent while the agent works is read before its turn closes. Before, one that came in a turn that ended in a pull request counted as answered without the agent having read it.
- A prompt the agent never took, because the session was stopped or the agent failed in its first seconds, is sent again with the next message.
- In a shared sandbox, the agent's conversation is kept from one turn to the next: the conversation files of Codex and Claude Code (`.codex/sessions`, `.claude/projects`), for each person in each session, at `~/.shuttle/conversations`. No sign-in is kept there, and what nobody has gone on with for 30 days is removed. A host that calls `startAgentRun` itself names them with the new optional `conversations`.
- An agent that starts a new conversation in a session that has already begun is told what was said so far. `BridgeTurnRequest` has a new optional `recap` for it.
- A Claude Code turn whose earlier conversation is gone starts a new one. Before, it failed with "claude reported an error".

The last two are in the sandbox's bridge. An Archil sandbox gets it with this release; on any other provider, rebuild the sandbox image.
