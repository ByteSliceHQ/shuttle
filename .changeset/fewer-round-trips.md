---
'@swirls/shuttle': minor
---

Agents make the tool calls they already know they need in one reply, and the engineer recruits a review only where there is a change to propose.

With no repository linked, the engineer still recruited a fresh-context review, which more than doubled how long a session took. It now checks such work by running it, and recruits a review there only when someone asks for one.

A declared agent's `instructions` are given `publishes`, whether the session has a repository to publish to, so an agent can be told only what is true of its session.
