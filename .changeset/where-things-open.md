---
'@swirls/shuttle': minor
---

`onOpen` on `Shuttle.Session` lets a page decide where things open. It is told what a person asked to see (an artifact, or an agent's events), and the session then opens none of its own tabs or panes, for a press or by itself. A page that wants the tabs and draws them its own way reads `useArtifactTabs()` and shows the active one with `Artifacts.Panel`.
