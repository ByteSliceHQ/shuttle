---
'@swirls/shuttle': minor
---

Add `@swirls/shuttle/quilt/worker`. `quiltPreviews({ bridge, bridgeHash })` serves the Quilt bridge on a host's preview origin and adds it to framed preview pages, so a host on Cloudflare Workers or Bun that routes its own previews gets the Browser tab's Quilt tools and agent browser questions without copying Shuttle's Worker code.
