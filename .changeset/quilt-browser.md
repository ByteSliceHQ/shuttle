---
'@swirls/shuttle': minor
---

Add Quilt tools to the Browser artifact for inspecting, commenting on and drawing over sandbox previews. Review screenshots, interactions, console output and network activity before adding them to a session draft. Hosts serving their own previews can install the bridge from `@swirls/shuttle/quilt/bridge`.

Coding agents can ask for browser context themselves: vendor agents get an `inspect_browser` MCP tool for a page summary, console, network, elements with their component and source, a screenshot, or the person's marks. The browsers following the session answer through the new `sandbox.browserAnswer` route, and a toolbar switch turns agent access off. `answerBrowserQuery` and `browserQuerySchema` in `@swirls/shuttle/quilt` let any host answer the same questions.
