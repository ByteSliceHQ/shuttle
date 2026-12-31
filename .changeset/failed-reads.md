---
'@swirls/shuttle': patch
---

Saving an edit to a session's file, or moving a session, now answers 503 and changes nothing when the session or its sandbox does not say whether agents are working. A failed answer used to be taken for "nobody is", so an edit could be written, or a session's files carried away, under a running agent.
