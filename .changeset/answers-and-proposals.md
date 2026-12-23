---
'@swirls/shuttle': minor
---

A person's answer to a Codex or Claude Code question always reaches the agent. It was handed to the
run once, from memory, and lost when the sandbox could not be reached or no turn was following the
run at that moment. It is now kept in the session's storage until the agent has it. With Looms
0.43.1 it also gets there while the agent works, where it had to wait for the turn to end.

An agent that changes several repositories gets each of them published. Codex and Claude Code could
propose a pull request for each, and only the last was kept: they are now asked about one after
another. `propose_pull_request` takes one `repo` for each call and no longer takes `repos`, of which
only the first was ever published.

What a published branch became is said in words, where the session showed the raw result.
