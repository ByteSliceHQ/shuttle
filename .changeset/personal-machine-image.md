---
'@swirls/shuttle': minor
---

A person's own Archil sandbox moves to the deployment's current image. Before, it kept the image it was first made from, so tools added to the image later were missing in it. Now, the next time it is used after it has stopped, a new sandbox is made from `ARCHIL_IMAGE`, the person's home and `/workspace` are carried to it straight from the old one, and the old one is deleted once every byte has arrived. Sign-ins, uncommitted work and repositories are kept; packages installed outside those two directories are not. A sandbox that is running is left alone, and a replacement that fails leaves the person with the sandbox they had.

An idle Archil sandbox is stopped after its idle time again. When its Durable Object had been put away in the meantime, the alarm took the sandbox for just used and set itself again, so the sandbox ran until Archil paused it at the 24-hour limit.

Every person's sandbox made before this release is replaced the first time it is used after it has stopped, since it does not record its image.

A person's sandbox can now have another name than `archilSandboxName` gives. A host that looks one up at Archil lists by `personalSandboxLabels(name)` and picks with `currentPersonalSandbox`, both from `@swirls/shuttle/sandbox/archil-personal`. In `@swirls/shuttle/sandbox/providers/archil`, `AlarmStorage` is now `MachineStorage` and also needs `get` and `put`, which a Durable Object's storage has.
