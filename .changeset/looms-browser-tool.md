---
'@swirls/shuttle': minor
---

Shuttle's own agents (the conductor and its workers) can ask the browser preview for context too, with an `inspect_browser` tool: a page summary, console, network, elements with their component and source, or the person's marks. The question goes out as the same live `shuttle.browser.requested` event under the session's native run key, and `sandbox.browserAnswer` hands an answer under that key to the session's run instead of the sandbox, so the browser side is unchanged. Hosts that subclass `ShuttleRun` get the new `answerBrowserQuery` method. Screenshots are left out for now: a Looms tool result cannot carry an image.
