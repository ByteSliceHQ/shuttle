---
'@swirls/shuttle': minor
---

Every call to Archil now has a time limit. A request, a process connection, or a start, attach, kill or resize that Archil never answers fails with an `ArchilTimeoutError` and drops its connection, so one lost answer no longer holds up every session on a machine. Reads are tried again, following a running command is tried again, and a sandbox whose creation was never confirmed is looked up by name instead of being created twice.
