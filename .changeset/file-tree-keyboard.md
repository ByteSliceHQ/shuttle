---
'@swirls/shuttle': minor
---

The workspace's file tree now works from the keyboard as a tree: it is one tab stop, Up and Down walk the rows on screen, Right opens a folder or steps into it, Left closes it or steps out to its folder, Home and End go to the ends, and Enter or Space opens a file. Tab comes back to the row last focused, or to the open file. Each row was its own tab stop before. Nothing looks different.

The control behind it is exported from the `ui` entry point for a host's own pages: `Tree` and `TreeItem`.
