---
'@swirls/shuttle': patch
---

Fix a session that merged what had landed into its work and could not publish it, because both had changed the same lines and the files came out the same as before. Its branch now stands on what it was merged with, so it no longer conflicts.
