---
'@swirls/shuttle': minor
---

Stopping a turn now stops the command it was running, on every sandbox provider. On Archil, Daytona and microsandbox the command used to go on until its own time limit while the stop reported success. The sandbox's `kill(execId)` now needs the command's id and answers `{ stopped }`, `false` when there was nothing to stop, and it fails when a running command could not be stopped. `HostProcess` no longer has a `pid`. A stop waits at most ten seconds for the sandbox to answer. When a command could not be stopped, the session records `shuttle.command.left_running` and says that it may still be running. A host that switches over every session event needs a case for it.

Removed from what a host can import: `killArgv` from `@swirls/shuttle/sandbox/container-workspace`, the `started` message of `RunnerOutbound` in `@swirls/shuttle/runner-protocol`, and `MemoryWorkspace.resetAbort`. Deploy the Worker before a desktop runner of this version: with an older Worker, the new runner cannot stop a command before its time limit.
