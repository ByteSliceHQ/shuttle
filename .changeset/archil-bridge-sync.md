---
'@swirls/shuttle': patch
---

Archil sandboxes run the agent bridge of the Shuttle release that drives them. A person's sandbox, or one stopped and started again, kept the bridge of the image it was made from, so its agents missed newer tools such as `inspect_browser`. Each time the sandbox object finds its machine running, it now writes the bridge it was built with over the image's when their digests differ.
