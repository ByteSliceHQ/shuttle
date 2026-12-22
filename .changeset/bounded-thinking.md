---
'@swirls/shuttle': minor
---

A model that thinks in circles is stopped. Some reasoning models, asked to review work with nothing
wrong in it, went over the same ground for minutes in one turn. A turn that has thought for 16,000
characters without replying is now ended, and the model answers from what it had already settled.
Models that run at high reasoning effort have no limit. A host that brings its own model adapter
does the same by wrapping it in `boundedThinking` from `@swirls/looms/agent`.
