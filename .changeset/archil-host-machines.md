---
'@swirls/shuttle': minor
---

A host chooses more of the Archil machine behind a sandbox it runs on its own key. `ArchilSandboxSpec` takes `name`, the machine's name at Archil (lower case letters, digits and hyphens, at most 63 characters), which Shuttle then uses to find, stop and delete it, and `idleStopSeconds`, how long the sandbox may go unused before Shuttle's own timer stops it, keeping its disk (30 minutes when left out). A host's label is kept where it has the same key as one Shuttle adds, so a host can label its machines with its own `kind`.

`SHUTTLE_PERSONAL_SANDBOXES=off` keeps no person's own sandbox in the deployment. On Daytona and Archil a session then stays in the sandbox it was bound to whoever gives it work, instead of moving to the sandbox of the person it works for, and the Archil provider refuses to make a person's sandbox at all. Left unset, nothing changes.

A vendor turn that runs on an organization's API key no longer reads the sandbox's sign-in files back after it. They were read and then dropped, since only a person's refreshed sign-in is kept; now they are not read at all (`TurnCredentials.keepsSignIn`).

The `shuttle.sandbox` label on an Archil sandbox is a value Archil accepts: a sandbox's name holds `:`, which Archil refuses in a label (it takes letters, digits, `.`, `_` and `-`, at most 63), so every sandbox create was refused. The `:` and anything else Archil refuses become `-`, and a longer name is shortened with a hash (`archilLabelValue`).
