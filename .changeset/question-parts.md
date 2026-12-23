---
'@swirls/shuttle': minor
---

The cards that answer an agent's questions come in parts with no look of their own. `Ask` is a question to answer, `Publish` is a proposal to publish and what came of it, and `PullReview` is a review to submit. `useAsk`, `usePublish` and `usePullReview` have the state and the actions alone, so a page can publish from a card of its own. `Shuttle.QuestionCard` is Shuttle's card for any of the three. See "Questions" in `docs/parts.md`.

- A pull request approved with its title left empty takes the title that was proposed, or the session's own, and no longer "Shuttle changes". `fallbackTitle` on `Publish.Root` gives it another.
- `AskUserForm` and `PullPublishCard` are no longer exported. Use `Shuttle.QuestionCard`, or the parts.
