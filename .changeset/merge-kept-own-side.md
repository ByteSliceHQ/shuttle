---
'@swirls/shuttle': patch
---

A session that merges the default branch and keeps its own side of every conflict now publishes that merge. Its files are then the same as before, and `propose_pull_request` answered "No change to the branch" and published nothing, so the branch went on conflicting with the default branch however often the session merged it. A change's first layer is now also published again when the commit it is made on has moved.
