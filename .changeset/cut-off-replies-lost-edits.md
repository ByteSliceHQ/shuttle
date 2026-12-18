---
'@swirls/shuttle': patch
---

Changes to one file in a sandbox now happen one at a time, in the order they were asked for. An agent that made several edits to a file in one turn could lose all but one of them while every call reported success.
