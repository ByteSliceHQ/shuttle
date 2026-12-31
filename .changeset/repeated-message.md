---
'@swirls/shuttle': patch
---

A message that repeats an earlier one word for word ("continue", then "continue" again) reaches a vendor agent. Before, it counted as already read, and the agent was sent an empty prompt. The same goes for a task given to a team member twice in the same words. Sessions already under way go on where they were.
