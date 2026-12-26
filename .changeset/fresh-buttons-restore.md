---
'@swirls/shuttle': patch
---

Checkpoint recovery and session restore now return the latest file contents after a same-size edit that follows staging. Workspace diffs show that edit instead of the older staged content.
