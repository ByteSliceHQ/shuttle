---
'@swirls/shuttle': patch
---

A Codex turn ends only when its own agent ends it. Codex can start other agents to help the one it was given, and it reports what they do on the same connection. The first of them to finish ended the whole turn: its report became the turn's answer, and the agent doing the work was stopped halfway. A helper's commands are still shown. What it says, thinks and counts is not passed on as the turn's.

The change is in the sandbox's bridge. An Archil sandbox gets it with this release; on any other provider, rebuild the sandbox image.
