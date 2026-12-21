---
'@swirls/shuttle': patch
---

A model's reply that reaches the output limit before it calls a tool no longer ends the agent's work as if it were the answer. The model is told it was cut off and asked to go on, up to twice in a row; text it had written is kept, and the turn's usage counts every call. If it is cut off a third time the turn ends as a failed model call that says so.

Changes to one file in a sandbox now happen one at a time, in the order they were asked for. An agent that made several edits to a file in one turn could lose all but one of them while every call reported success.
