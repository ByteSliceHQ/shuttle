---
'@swirls/shuttle': patch
---

Moving a person's Archil sandbox to a new image no longer fails now and then with `aborted` when every file had arrived. The new sandbox hung up as soon as `tar` had read the end of the archive, which could be just before the old one had finished sending. It now reads to the end of what is sent, and a copy that is cut short still fails. An archive that cannot be unpacked now fails with what `tar` said about it. The old sandbox also stops at once, instead of waiting until the move runs out of time, when the new one goes away while its own `tar` is ending.

The change is in the sandbox's bridge. An Archil sandbox gets it with this release.
