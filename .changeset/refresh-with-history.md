---
'@swirls/shuttle': patch
---

Fix a session that could not combine its work with the default branch when someone had pushed just before it started. It now has the history both share, so the merged work no longer conflicts with what it merged.
