---
'@swirls/shuttle': minor
---

People can delete their own cloud machine. `Shuttle.CloudMachine` goes on the page with their sign-ins: it asks for confirmation, says what is deleted, and when the machine is kept lists the sessions and repositories with work that is not known to be saved, each with why, and names the commits to save. It draws nothing for someone with no cloud machine. For a look of your own there are the `Machine` parts and `useMachine()`. `GET /workspace/machine` (`api.connections.machine`) says whether there is a machine to delete, without making or starting it. A host with a sandbox of its own in place of `SessionSandbox` adds `isDeletable()` to it.
