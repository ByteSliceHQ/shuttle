---
'@swirls/shuttle': patch
---

Fix a session's conversation being filled by one command that printed a compiled program or another binary file. Its data is now named in the output and not shown, and the text around it is kept.
