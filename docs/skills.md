# Skills

A skill is a folder of instructions for one kind of work: a `SKILL.md` that says when to use it
and what to do, and whatever files that points at (references, templates, scripts). A host gives
its sessions skills so that the agents working in them write code the way the host wants it
written: its language, its framework, its house style.

Skills come in bundles, which are named sets a host hands over together. Shuttle copies a
session's bundles into its sandbox and makes them known to every agent that works there. An agent
reads a skill when the work calls for it, so a skill costs one line of context until it is used.

Shuttle ships the mechanism and no skills. Which skills a session has is the host's to say, so a
product built on Shuttle gives its sessions its own, written for its own users.

## A skill

```text
tanstack-start/
  SKILL.md
  references/server-functions.md
  templates/route.tsx
```

`SKILL.md` starts with front matter. The description is the line every agent is shown, so it says
when the skill applies, not only what it is about.

```markdown
---
name: tanstack-start
description: Routes, loaders and server functions in a TanStack Start app. Use for any change under src/routes.
---

# TanStack Start

Read `references/server-functions.md` before writing a server function.
```

A skill's name is its folder's: lower-case letters, digits, `.`, `_` and `-`, at most 64
characters. A bundle is named the same way. Everywhere a skill is shown it is called
`<bundle>:<skill>` (`house:tanstack-start`), so two bundles may each have a skill of one name. A
description is cut at 1024 characters. A file's path stays inside its skill's folder.

## Giving sessions skills

A host supplies the `skills` port. It is asked each time a session's sandbox is prepared, with the
run's id, its organization, the session's environment scope and the metadata the host attached
when it started the session, so one host can give different sessions different skills.

```ts
import { defineSkillBundle, fixedSkills, type ShuttleHost } from '@swirls/shuttle/engine'

const house = defineSkillBundle('house', {
  'tanstack-start': {
    'SKILL.md': tanstackStartSkill,
    'references/server-functions.md': serverFunctions,
  },
})

export const host = (env: Env): ShuttleHost => ({
  env,
  ports: {
    // Every session gets the same bundles.
    skills: fixedSkills([house]),
  },
})
```

A port of the host's own chooses by session:

```ts
skills: {
  bundles: async ({ orgId, metadata }) =>
    metadata.kind === 'design' ? [house, design] : [house],
}
```

The order of the bundles is the host's order of importance, most important first. It decides
which skills keep their descriptions when there are more than an agent's list has room for (see
[what an agent is told](#what-an-agent-is-told)). A session is given at most 200 skills and 16 MB
of skill files; a skill that does not fit, or that could not be written, is left out and the rest
are placed. What was left out, and why, is on the session (see
[which skills a session has](#which-skills-a-session-has)).

### Bundles kept as folders

A Worker has no file system, so a host on one reads its skill folders while it builds and ships
what it read. `readSkillBundle` turns a directory into a bundle: every folder in it that has a
`SKILL.md` is a skill, with all the files under it.

```ts
// scripts/skills.ts, run before the Worker is built
import { readSkillBundle } from '@swirls/shuttle/sandbox/skills-directory'

const bundle = await readSkillBundle('house', 'skills')

await Bun.write('src/skills.generated.json', JSON.stringify(bundle))
```

A bundle with only text files is plain JSON. A file that is not text is read as bytes, which JSON
does not keep; ship those another way, or leave them out of a bundle that is written as JSON.

## Where skills are in a sandbox

Each session has a folder of its own in its sandbox, beside its worktree and never inside it:

```text
/workspace/.shuttle/<run>/
  attachments/     files people attached to their messages
  share/           files an agent wants shown to the people in the session
  skills/
    INDEX.md       every skill, its description and its path
    house/                          one folder for each bundle
      .claude-plugin/plugin.json    written by Shuttle
      skills/
        tanstack-start/
          SKILL.md
          references/server-functions.md
```

A bundle's folder is laid out as a plugin, which is the form Claude Code loads as it stands.
Shuttle writes the manifest; a host's bundle is only its skills.

Because skills are outside the worktree they are not part of the session's changes, are not saved
with its work, and never reach a pull request. When a session moves to another sandbox its skills
are placed again there.

Skills are written when they differ from what the sandbox was last given, and all at once: the
folder is replaced, so a skill the host stops giving is gone. A sandbox that has the session's
skills already costs one question of the port and no writes.

Placing skills never fails a session. If the host's port or the sandbox fails, the session works
with the skills it had before, and the port is asked again the next time the sandbox is prepared.

Skills in a sandbox are files there. The agent can read them, and so can anyone who can open a
terminal or the file tree in that session. A skill shapes what an agent does; it is not a place
to keep something the people in the session must not see.

## What an agent is told

Each agent learns of the session's skills in the way it works best with.

- **Claude Code** is started with each bundle as a plugin (`--plugin-dir`). It lists the skills
  itself, opens one with its own skill tool, and keeps the ones it used through a long
  conversation. Its standing instructions only say that the session has skills, and where the
  index is in case they did not load.
- **Codex, Cursor and Antigravity** get the list in their standing instructions for each turn:
  each skill's name, its description, and the path of its `SKILL.md`, with the rule to read a
  skill before work it describes.
- **Shuttle's own worker** is pointed at `INDEX.md`.

The list has a budget of 8000 characters. Past it, skills are listed by name and path alone,
starting from the last bundle's last skill, and the agent is told their descriptions are in
`INDEX.md`. No skill loses its name, so put the bundles that matter most first.

## Which skills a session has

Once a session's sandbox is bound, Shuttle gives it its skills and records a `skills.placed`
event on the session: the sandbox, each skill's name, description and bundle, and what the host
offered that was left out, one line each with the reason. A host that reads a session's log sees
there what its agents were working with.

The same is read at any time, with each skill's path in the sandbox:

```ts
import { headlessSkills } from '@swirls/shuttle/engine'

const { sandboxName, skills, skipped } = await headlessSkills(host, runId)
```

Over HTTP it is `GET /sessions/{id}/skills`.

## Changing a running session's skills

A run asks the port when it prepares its sandbox: when its object starts, and when the session
moves to another sandbox. A host whose skills change while a session runs (a new version is
published, someone installs one) asks for them anew:

```ts
import { refreshHeadlessSkills } from '@swirls/shuttle/engine'

const { changed, failed, skills } = await refreshHeadlessSkills(host, runId, acting)
```

Over HTTP it is `POST /sessions/{id}/skills/refresh`. The port is asked as it is at the start,
the sandbox is made to hold what it answers, and a change is recorded as a new `skills.placed`
event from whoever asked. Agents have the new skills from their next turn; a turn under way
finishes with what it started with. `failed` says why when the port or the sandbox could not be
reached, and the session keeps the skills it had.

This is the piece a host builds installing on: keep what each organization or session has
installed in the host's own store, answer it from the port, and refresh the sessions it touches.
Shuttle has no store of installed skills of its own.
