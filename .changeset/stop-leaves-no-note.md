---
'@swirls/shuttle': patch
---

A command stopped just before it starts no longer runs for a few seconds first. Stopping a command
no longer sometimes leaves a small file of its own in the sandbox's `/tmp`.
