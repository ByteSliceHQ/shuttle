---
'@swirls/shuttle': patch
---

Increase coding session agent turn limits (`worker` 60 -> 300, `reviewer` 200 -> 400, `conductor` 500 -> 1000) and enable proactive context compaction at 120k input tokens so long multi-file coding and scaffolding tasks do not fail mid-flight.
