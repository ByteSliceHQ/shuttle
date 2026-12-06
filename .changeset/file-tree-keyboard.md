---
'@swirls/shuttle': minor
---

The workspace's file tree now works from the keyboard as a tree: one tab stop, Up and Down to walk the rows, Right and Left to open and close a folder or step in and out of it, Home and End for the ends, and Enter or Space to open a file. Each row was its own tab stop before. Nothing looks different.

The control behind it is exported from the `ui` entry point for a host's own pages: `Tree` and `TreeItem`.

Keyboard focus now stays in the workspace viewer when a file is opened from the tree, when the tree is shown again, and when "Go to file" closes. Each of these used to drop focus to the page.
