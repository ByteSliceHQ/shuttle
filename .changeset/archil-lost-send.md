---
'@swirls/shuttle': patch
---

A command in an Archil sandbox no longer fails with `socket closed` when its connection goes away just as Shuttle sends to it. The command is followed again on a new connection, and input that had not been sent is sent there. If the connection goes away after part of a command's input was sent, the command now fails with an error that says so, since Archil does not report how much of it arrived.
