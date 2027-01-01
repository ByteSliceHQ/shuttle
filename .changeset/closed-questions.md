---
'@swirls/shuttle': patch
---

A session no longer looks at work for good after someone wrote to Codex or Claude Code in the middle of a turn. The agent read the message as it worked, but the session page and the session's progress still waited for a turn of its own, so they said "working" until the next message.

A question an agent asked in the middle of its turn is closed once that turn ends. The card stayed open, and an answer given to it reached no one. It now says that the agent is no longer waiting for an answer.
