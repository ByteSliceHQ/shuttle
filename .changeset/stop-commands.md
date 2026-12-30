---
'@swirls/shuttle': minor
---

Stopping a turn now stops the command it was running, on every sandbox provider. On Archil, Daytona and microsandbox the command used to go on until its own time limit while the stop reported success. The sandbox's `kill(execId)` now needs the command's id and answers `{ stopped }`, `false` when there was nothing to stop, and it fails when a running command could not be stopped. `HostProcess` no longer has a `pid`. A stop waits at most ten seconds for the sandbox to answer, then says the command may still be running.
