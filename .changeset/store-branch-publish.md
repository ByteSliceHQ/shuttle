---
'@swirls/shuttle': patch
---

Fix publishing and session feedback for store-hosted (`origin.kind === 'store'`) repositories.

- Include `repoLabel` and per-layer `outcome` (`opened`, `updated`, `unchanged`) on `shuttle.pr.published`, and recognize branch-only publishes and already-published branches in `preparePrPublishGate`.
- Update `sessionFeed`, `PullPublishCard`, and `SessionHeader` to record and render published store branches instead of dropping `shuttle.pr.published` events with an empty `pulls` array.
- Update conductor, narrator, worker, and `propose_pull_request` instructions so agents report published change branches (`review.kind === 'branch'`) accurately instead of treating empty `pulls` as a GitHub failure.
