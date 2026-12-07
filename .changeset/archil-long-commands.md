---
'@swirls/shuttle': patch
---

A command in an Archil sandbox is no longer cut off when its process connection goes away before it exits. From a Durable Object on Cloudflare, a connection that carried nothing for about two minutes was seen to close, so `sleep 180`, or a long install or test run that printed little, failed with "Archil process connection closed before exit" while it went on running in the sandbox. The Archil host now attaches to the command again on a new connection from the output it already took, so nothing is lost or repeated, and the command runs to its exit. A `ProcessRunner` passed to `archilHost` now also needs `attach` (`SandboxProcesses` has it), and a lost connection rejects with `ProcessConnectionLost`.
