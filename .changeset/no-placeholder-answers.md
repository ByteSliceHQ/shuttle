---
'@swirls/shuttle': minor
---

Shuttle's own agent no longer answers from a placeholder when it has no model key.

- With no key from `credentials.modelKey` or `OPENROUTER_API_KEY`, and no adapter from the `llm` port, a turn says that the agent needs a model key and what to do. For offline development, set `SHUTTLE_LLM=stub` to get the old placeholder back.
- Switching a session, or the default for new sessions, to Shuttle's own agent without a key answers 400 with the reason. `LlmModel` has a new `unavailable`, and the agent picker shows the agent as needing a model key. `HarnessSwitcher` takes `unavailable` and `onOpen`.
- An empty string from `modelKey` now counts as no key.
- A session switched to another agent keeps the right name on each message. Before, a reply from Shuttle's own agent went by the vendor agent that had run before it, and earlier messages took the new agent's name. Feed items have `ranBy`, `useConversation().identity` takes the row as a second argument, and `SessionFeed.vendorAgents` holds null for a thread Shuttle's own agent ran last.
