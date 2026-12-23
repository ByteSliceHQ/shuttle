---
'@swirls/shuttle': minor
---

A session's message box and conversation are quieter, and take their width from the pane they are in.

- The message box is one line that grows, with small buttons in its bottom row and one round button at the end. That button sends, and while an agent works and nothing is written it stops the agent. The context meter sits in the same row. "Ask without interrupting" is an icon until it is on, "Interrupt and send" shows once there is something to send, and choosing who a message is for shows only where there is more than one agent to choose.
- An empty box says who it reaches, such as "Message the engineer…". `composerAffordances(team).placeholder` is those words.
- The line under the box is left out when it has nothing to offer: a host with one model and no other agents gives it no model picker, and `context={null}` on `Shuttle.Composer` leaves out what the session works from. Before, `null` stood for the default.
- The brief a session starts from shows its first two lines, with "Show all" where there is more.
- The Browser artifact and `Shuttle.PreviewFrame` show one Comment button until someone marks the page. Inspect, draw, the screenshot and the page's context come out with it, and go away with Esc, Browse or Clear when no marks are left. For a workspace file, its source and its download are on that same bar, and the row that repeated the file's name is gone.
- Two new tokens, `--icon` and `--placeholder`, colour the box's buttons at rest and the words of an empty one. A host that sets its own colours sets them under `:root` with the rest.
