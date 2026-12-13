---
'@swirls/shuttle': minor
---

Vendor agents run on Archil. An agent run's bridge is now started in a process group of its own before the command that launches it returns; before, a provider that ends a command's process group when the command returns (Archil does) killed the bridge before it wrote anything, so every sign-in and turn there stopped before it started. Stopping a run signals the bridge as before and, 10 seconds later, kills whatever is still in its group, the vendor's command line included (`stopAgentRun` takes `graceSeconds`). The agents are told to keep a server running with `(set -m; nohup <command> > /tmp/<name>.log 2>&1 < /dev/null &)`, which survives the same end.

A person's own Archil sandbox makes the config directories it pins (`/root/.claude` and `/root/.codex`, owner only) each time it is found running, before its first command, so Codex can sign in there. An agent run also makes the `CLAUDE_CONFIG_DIR` and `CODEX_HOME` its environment names, in a home of its own too, when they are missing.

A run now records its process's start time beside its pid, so a pid taken by another process after a container restart, which keeps the host's boot id, is not taken for the run. Archil and Daytona sandboxes no longer report themselves asleep for up to 10 seconds after they were woken.

New `ShuttleHost.lockSessionDefaults`: when true, no one may change the harness and team new sessions start with. `PUT /workspace/connections/default` answers 403, the connections listing carries `defaultsLocked: true` (a new field, false otherwise), and the composer changes only the session while `useDefaultHarness().save` saves nothing; neither shows an error. `sessionDefaultsLocked(state)` is exported for a host's own forms.
