---
'@swirls/shuttle': minor
---

A session on a pull request now answers messages that name no agent. Its reviewer is the session's lead like any other: it takes the messages people send, is started again when it fails, on the same pull request and with the messages that were waiting, and the session shows as working only while it works. Such messages used to wait for ever for a lead that was never started, and the session showed as working all the while. `shuttle.agent.spawned` still names it with the role `reviewer`, now with its `generation`. `shuttle.helper.reported` no longer carries `lead`, since a report always goes to the lead. In a session on a pull request that is already open, the reviewer it has becomes its lead and is handed the messages that were waiting. If that reviewer had already failed, start a new review: the session does not know it failed.
