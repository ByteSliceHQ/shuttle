---
'@swirls/shuttle': patch
---

A session sent a message reads as working until its agents have taken the message up. Before, `headlessOutcome` (and the workspace's activity for the session) read a stopped or finished session as `completed` from the moment the message was recorded until the session read it, so a host that polls after `sendHeadlessMessage` could take the session for finished with nothing done. This is what lets a host resume a headless session a person stopped: `stopHeadlessSession` leaves the session open with its conversation, and a message sent afterwards is taken up by the conductor with everything it was told before.
