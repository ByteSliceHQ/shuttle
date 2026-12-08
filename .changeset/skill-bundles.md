---
'@swirls/shuttle': minor
---

A host can give its sessions skills: folders of instructions (a `SKILL.md` and the files it points at) that every agent in the session knows of and reads when the work calls for one. Shuttle ships the mechanism and no skills, so each host gives its own.

- `ports.skills` on a `ShuttleHost` is the new `SkillsPort`: `bundles({ runId, orgId, scope, metadata })` answers the `SkillBundle`s a session gets, most important first. It is asked when a session's sandbox is prepared, so the answer may differ by organization or session. A host that leaves it out changes nothing.
- `defineSkillBundle`, `defineSkill` and `fixedSkills`, from `@swirls/shuttle/engine`, make a bundle from files and a port that gives every session the same bundles. `readSkillBundle`, from `@swirls/shuttle/sandbox/skills-directory`, reads a bundle from a directory in a build script.
- Skills are copied into the session's own folder in its sandbox, `/workspace/.shuttle/<run>/skills/<bundle>/skills/<skill>`, beside its worktree: they are not part of the session's changes, and are placed again when the session moves. A skill is called `<bundle>:<skill>`, so two bundles may each have one of the same name.
- Claude Code loads each bundle as a plugin and uses its own skill tool. Codex, Cursor and Antigravity are given the list in their standing instructions, cut to names alone past 8000 characters, the last bundles first. The sandbox image has to be rebuilt for Claude Code to load them itself: an older bridge passes over the new `plugins` field of a turn, and the agent is then pointed at the index of skills.
- A session records which skills it was given as a `skills.placed` event. `headlessSkills(host, runId)` and `GET /sessions/{id}/skills` read them, with what the host offered that was left out and why.
- `refreshHeadlessSkills(host, runId, acting)` and `POST /sessions/{id}/skills/refresh` ask the port anew for a running session, for a host whose skills changed after it started. Agents have what it answers from their next turn. `headlessSessions(host)` has both as `skills` and `refreshSkills`.

See `docs/skills.md`.
