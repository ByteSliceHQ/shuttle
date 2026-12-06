---
'@swirls/shuttle': minor
---

The workspace's file tree now works from the keyboard as a tree: it is one tab stop, Up and Down walk the rows on screen, Right opens a folder or steps into it, Left closes it or steps out to its folder, Home and End go to the ends, and Enter or Space opens a file. Tab comes back to the row last focused, or to the open file. Each row was its own tab stop before. Nothing looks different.

The control behind it is exported from the `ui` entry point for a host's own pages: `Tree` and `TreeItem`.

Keyboard focus stays in the workspace viewer when what had it is redrawn. Opening a file from the tree in a narrow pane takes focus to the file's tab, and showing the tree again from its button takes it into the tree. Picking a file in "Go to file" takes focus to that file's tab, and closing the search without picking returns it to where it was. Each of these used to drop focus to the page.
