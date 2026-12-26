---
'@swirls/shuttle': patch
---

One failed read of `GET /capabilities` no longer leaves a session without its workbench until the
page is reloaded. The failure was kept as if the backend had not said what it serves.
`host.capabilities()` now rejects when the backend could not be reached or answered with an error,
and asks again the next time. `capabilitiesQuery` retries by your query client's own rules, with the
HTTP status on the error. A backend with no such route still answers `null`. If you call
`host.capabilities()` yourself, handle the rejection.
