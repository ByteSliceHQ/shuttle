---
'@swirls/shuttle': minor
---

Retire the App preview tab and the Web app starter in favour of the Browser tab. The Browser tab now opens a workspace HTML file in a sandboxed frame with Quilt inside, so it works without preview hosting and lists the workspace's HTML files when nothing is open. It adds Fit, tablet and phone widths, and a findings bar for console errors, failed requests, sideways scrolling and unlabeled controls that can be added to the draft. Quilt's report carries the overflow and unlabeled checks, so agents see them in `inspect_browser`. Breaking: `appBrief` is no longer exported, `servesPreviews` takes whether the backend serves previews, and `connectQuilt` takes null for a sandboxed document.
