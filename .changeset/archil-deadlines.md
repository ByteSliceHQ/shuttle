---
'@swirls/shuttle': minor
---

Calls to Archil now have a time limit. A request, a process connection, or a start, attach, kill or resize that Archil never answers fails with an `ArchilTimeoutError` and drops its connection, so one lost answer no longer holds up every session on a machine. Reads are tried again, following a running command is tried again, and a sandbox whose creation was never confirmed is looked up by name instead of being created twice. A command is followed for as long as its own limit lets it run, and reading or writing one file through a connection that goes silent has no limit of its own yet.
