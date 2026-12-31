# Hosting Shuttle

Shuttle's sessions, pull requests, reflection and workspace run from packages a host can import.
`apps/worker` is one host: Shuttle's own app. Another Worker can run the same engine under a
different product.

## Packages

| Package            | What it holds                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| `@shuttle/git`     | GitHub App access and webhooks, git stores (`StoreAccess`). Env type `GitEnv`.                   |
| `@shuttle/sandbox` | Sandbox providers, the sandbox Durable Object, the bridge and its container image. `SandboxEnv`. |
| `@shuttle/engine`  | Sessions, pulls, reflect, workspace, agents, vendor harnesses, `shuttleModules`. `EngineEnv`.    |
| `@shuttle/core`    | Event and schema definitions shared with the web app.                                            |

Each exports TypeScript source (`"./*": "./src/*.ts"`), so a host in the same Bun workspace imports
them directly. Env types layer: `GitEnv` ← `SandboxEnv` ← `EngineEnv` ← the host's own env. A host
declares the bindings it provides and passes them as `env`.

## Composition root

```ts
import type { ShuttleHost } from '@shuttle/engine'
import { EventFirehose, SessionSandbox, ShuttleRun } from '@shuttle/engine/worker'

export { EventFirehose }

export class LoomsRun extends ShuttleRun<HostEnv> {
  protected override host(env: HostEnv): ShuttleHost {
    return { env, ports: {/* what this host replaces */} }
  }
}

// A host that replaces nothing the sandbox uses exports `SessionSandbox` as it is.
export class Sandbox extends SessionSandbox<HostEnv> {
  protected override environment(env: HostEnv) {
    return {
      ...env,
      GIT_ACCESS: hostGit(env),
      STORE: hostStore(env),
      SNAPSHOT_SOURCE: hostSnapshots(env),
    }
  }
}
```

`ShuttleRun` is the Durable Object every Shuttle run lives in. It registers `shuttleModules(host, …)`
with Looms and answers the calls the engine makes from one run to another (`LoomsRunStub`: who may
open a session, where its sandbox is, its agents and models). A host overrides `configure` only to
add to what it returns, as `apps/worker/src/index.ts` adds its timing observer.

The sandbox is a Durable Object of its own, so it does not see the run's ports. It clones, saves
and reads with what `environment` returns: a host that supplies the `git`, `store` and
`snapshots` ports gives the same objects there as `GIT_ACCESS`, `STORE` and `SNAPSHOT_SOURCE`, or
the sandbox falls back to Shuttle's own GitHub App key and Code Storage key.
Every call names the run it is for, so a port can tell which session asks. The `environment` port
is not needed there: the run asks it for a session's values and hands them to the sandbox with each
command, setup and agent turn.

The host binds `LOOMS_RUN` to its subclass, `SANDBOX` to `SessionSandbox` or its subclass of it, and
`EVENT_FIREHOSE` to `EventFirehose`, as `apps/worker/wrangler.jsonc` does. Those three classes load only in a Worker,
which is why they have an entry point of their own. `@shuttle/engine` itself loads anywhere, so a
host's other code and its tests can import the ports and the headless API under Bun or Node.

### Copying a run's events somewhere else

Shuttle projects each run's events to what it needs itself. A host that also wants them somewhere
of its own, such as an event log or a stream, returns projectors from `host`:

```ts
protected override host(env: HostEnv): ShuttleHost {
  return {
    env,
    ports: {},
    projectors: ({ runId }) => [eventLog(env, runId)],
  }
}
```

It is asked once for each run, when the run's object is configured, and its projectors run after
Shuttle's own. A projector is Looms's: `@swirls/looms/projectors` has the interface and the ones
Looms ships. A run's attributes are Shuttle's (`sessionId`, `folderId`, `repo`, `kind`), so a
projector that files events by organization reads it from the run's id (`orgOfRun` in
`@swirls/shuttle/api`).

### Following a session's progress

A host that shows where a session stands in a page of its own, or keeps it in its own tables,
takes it as one typed snapshot instead of folding the session's events itself:

```ts
protected override host(env: HostEnv): ShuttleHost {
  return {
    env,
    ports: {},
    progress: ({ runId }) => async (progress, changed) => {
      await saveProgress(env, runId, progress)

      if (changed.includes('plan')) {
        await notifyPlan(env, runId, progress.plan)
      }
    },
  }
}
```

`progress` is asked once for each run, when the run's object is configured, and what it answers is
called for sessions only. `SessionProgress` (`version: 1`) holds:

- `activity`: `working`, `needs_input`, `idle` or `error`.
- `question`: the question the session is blocked on, as `headlessOutcome` gives it, or null.
- `pullRequests` and `changes`: the pull requests the session opened, and every layer it
  published, as `headlessOutcome` gives them.
- `previews`: the pages its agents opened with `open_preview`, the latest last. Each is a
  `target` (`{ port, path? }` for a server in the sandbox, `{ file }` for an HTML file in the
  worktree, named `<repository>/<path>`), the agent thread that opened it (`by`) and the `seq`
  of the event.
- `agents`: the agents the session started, each with its `threadId`, `name`, `role` and `state`.
- `plan`: `{ revision, items, source }`. An item is `{ id, title, status, detail? }` with
  `status` one of `pending`, `in_progress`, `completed` or `cancelled`.

The call is made only when the snapshot differs from the one the host last took, with the parts
that differ in `changed`, and one batch of events makes one call. The host is told where the
session stands now, never where it once stood: a session whose log is read from its start, as on
the first deploy of a host that takes progress, makes one call, with the snapshot at the end of
the log, and not one for each stretch of its history (a question that was answered since is not
reported). A call that fails is made again: three more times, after waits that double from a
second, with nothing new recorded in between. If the host is still away the call is given up, so
the session is never held up, and it is made again, with the newest snapshot and everything that
changed since, when the session next records something. Because a call can be repeated after a
failure, treat it as idempotent. The snapshot is kept in the run's own storage, so
`headlessProgress(host, runId)` reads it on demand whether or not the host takes the calls. The
reducer is `reduceSessionProgress` in `@swirls/shuttle/core/session-progress`, with the Effect
schemas (`SessionProgressSchema`, `PlanItemSchema`, `SessionOutcomeSchema`) for a host that stores
or sends a snapshot; the React parts fold a session's log with the same one.

### Writing a run's ids your own way

Looms draws an id for each thread, event and wait in a run, and a session derives one for each
child thread it starts, so a replay names the same child. By default they are Looms's TypeIDs
(`thr_`, `evt_`, `wait_` and 26 characters). A host that keeps run data in tables of its own, and
wants the ids to match them, returns a format from `host`:

```ts
protected override host(env: HostEnv): ShuttleHost {
  return { env, ports: {}, ids: myIds }
}
```

`ids` is Looms's `LoomsIds` (`@swirls/looms/core`): `create(kind)` draws an id and
`derive(kind, parts)` names a child, and must give the same id for the same parts. An id is a
non-empty string with no `:`. Give the same format wherever the host is built, so the routes that
reach a run use it too, and in a browser pass it through `runStore` on the React host. Changing
the format renames every derived child, so a session in flight across the change will not replay.

## From npm

A host outside this repository installs `@swirls/shuttle`, which carries the same packages built to
JavaScript with their types:

| In this repository          | From npm                           |
| --------------------------- | ---------------------------------- |
| `@shuttle/engine`           | `@swirls/shuttle/engine`           |
| `@shuttle/engine/worker`    | `@swirls/shuttle/engine/worker`    |
| `@shuttle/engine/<module>`  | `@swirls/shuttle/engine/<module>`  |
| `@shuttle/git/<module>`     | `@swirls/shuttle/git/<module>`     |
| `@shuttle/sandbox/<module>` | `@swirls/shuttle/sandbox/<module>` |

The host's `@swirls/looms` and `effect` versions have to be the ones `@swirls/shuttle` depends on,
so it installs one copy of each. Its `tsconfig` has `@cloudflare/workers-types` in `types`, for the
bindings the engine's types name, and `skipLibCheck` on.

What only the engine needs is not installed with the package, so a page that uses the React parts
does not carry it. A host that runs the engine installs these beside it, at the ranges in the
package's `peerDependencies`: `ai`, `@cloudflare/sandbox` and `@daytona/sdk`.

The sandbox's container image is not in the npm package. A host that runs sandboxes in containers
or on Daytona builds it from `packages/sandbox/Dockerfile` in this repository; one that runs them
in memory or on people's own machines needs no image.

## Serving the API

A page that shows a session (the parts in `@swirls/shuttle/react`) talks to Shuttle's HTTP API. The
engine serves it in modules, and a host mounts the ones it wants:

```ts
import { serveShuttle } from '@swirls/shuttle/engine'
import { shuttleApiModules } from '@swirls/shuttle/engine/worker'

export default {
  async fetch(request: Request, env: HostEnv, ctx: ExecutionContext) {
    const shuttle = serveShuttle(host(env), {
      modules: shuttleApiModules,
      origins: ['https://app.example'],
      grantSecret: env.SHUTTLE_GRANT_SECRET,
    })

    return (await shuttle(request, ctx)) ?? theHostsOwnRoutes(request, env)
  },
}
```

| Module        | Serves                                                                      | Needs               |
| ------------- | --------------------------------------------------------------------------- | ------------------- |
| `runsApi`     | A run's log, live, and the signals a browser may send it. `/runs/:id/…`     | A Worker            |
| `sessionApi`  | A session, its playbook and its sandbox's files. `/sessions/…`, `/playbook` |                     |
| `assetsApi`   | Attachments and the media agents make. `/sessions/:id/assets`               | The `ASSETS` bucket |
| `terminalApi` | A session's terminal. `/sessions/:id/sandbox/terminal`                      | A container sandbox |
| `firehoseApi` | The organization's stream of what its public sessions do. `/firehose`       |                     |

One more module is left out of `shuttleApiModules`, because a host turns it on deliberately:

| Module             | Serves                                                                                                                                                 | Needs                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| `connectionsApi()` | Signing in to coding agents with a person's own subscription, and deleting the machine they do it on. `/workspace/connections/…`, `/workspace/machine` | A container sandbox and `SHUTTLE_CREDENTIALS_KEY` |

`shuttleApiModules` is all of the others. `runsApi` forwards to Durable Objects, so it is exported from
`@swirls/shuttle/engine/worker`; the others, in `portableApiModules`, load anywhere. Every module
shows what `runsApi` streams, so a host that mounts any of them mounts it. A module is an object
(`ApiModule`: a name, the paths it claims, a handler), so a host adds its own beside these, as
Shuttle's app does for its workspace routes.

`serveShuttle` answers `null` for a path no mounted module claims, which is how a host puts it in
front of routes of its own. A host whose own routes share Shuttle's paths (a `/runs` or
`/sessions` of its own) mounts Shuttle under a path with `basePath`:

```ts
const shuttle = serveShuttle(host(env), {
  modules: shuttleApiModules,
  basePath: '/shuttle',
})
```

It then answers every path under `/shuttle` and `null` for the rest. It takes `/shuttle` off before
a module sees the path, so `GET /shuttle/capabilities`, `POST /shuttle/runs/:id/grant` and
`/shuttle/sessions/…` reach the routes they name. A path under it that no module claims gets a 404,
which carries the cross-origin headers for a listed origin, so a page there can read it. The page's
`baseUrl` includes the path: `createShuttleHost({ baseUrl: 'https://app.example/shuttle' })`. For a path it does claim it asks the `identity` port who the request
acts for (401 for nobody), checks that they may open the run the path names (404 otherwise), and
only then offers the request to the modules. `GET /capabilities` says which modules are mounted,
so a page can leave out what the host does not serve.

A page on the host's own origin needs nothing more. For a page on another origin:

- `origins` lists the pages' origins, and answers to them carry the headers a browser needs.
- `grantSecret` lets the page read a run's log over a WebSocket, which cannot carry a sign-in:
  `POST /runs/:id/grant` gives someone who may open the run a short-lived read grant, and the run's
  log accepts it in place of a sign-in (`grant` on `LoomsProvider`, in `@swirls/looms/react`).

Two more ports feed the API: `people` says who is in an organization, which sharing a session is
checked against, and `previews` keeps the keys of preview hostnames. Without them a session is
shared with no one and has no preview.

### Agents and teams

A session runs on a team of agents: a lead, the members it can hand work to, and optionally an
agent that answers questions beside the work. A team of one is a lead alone; there is no other
kind of team. Every message goes to the lead as the person wrote it, and the lead decides whether
it is a question, a correction or new work. Nothing labels a message first.

A host declares the teams it offers on its `ShuttleHost`. One that declares none gets Shuttle's
own, named `engineer` (`SHUTTLE_TEAM`): one engineer that does the work itself and recruits its
own helpers when the work calls for it, the vendor agents the person has connected as members it
can hand work to, and an aside that answers questions beside the work. Its agents are exported
(`engineerAgent`, `asideAgent`, `vendorAgents`, `workerAgent`, `reviewerAgent`) for a host that
builds a team of its own from them.

```ts
import {
  asideAgent,
  defineShuttleAgent,
  defineTeam,
  engineerAgent,
  type ShuttleHost,
} from '@swirls/shuttle/engine'

const coder = defineShuttleAgent({
  name: 'coder',
  label: 'Coder',
  conversational: true,
  recruit: true,
  instructions: ({ shuttle, publishes }) => [
    'You are the coding agent of this session. Do the work yourself.',
    shuttle.sandbox,
    shuttle.previews,
    shuttle.uncommitted,
    publishes ? shuttle.pulls : '',
  ],
  tools: ({ shuttle }) => [shuttle.files, shuttle.shell, shuttle.share, shuttle.pulls, lookup],
})

const own = defineTeam({ name: 'own', lead: coder })
const engineer = defineTeam({ name: 'engineer', lead: engineerAgent, aside: asideAgent })

const host = (env: Env): ShuttleHost => ({
  env,
  teams: [engineer, own],
  defaultTeam: 'engineer',
})
```

- **An agent** is declared from what Shuttle gives every agent (`shuttle`): its standing
  instructions (the worktree, previews, publishing, skills) and its own tools for the run, so a
  host's agent never copies either. `shuttle.preview` is the `open_preview` tool, which shows
  the person a server by its port or an HTML file from the worktree once it has checked that it
  is there; give an agent that holds it the `shuttle.openPreview` instruction in place of
  `shuttle.previews`, which tells an agent without the tool to name the port. `publishes` says
  whether the session has a repository to publish to, which is when an agent holds the pull
  request tools: say only what is true of the session, since a model told both cases can act on
  the wrong one. `shuttle.plan` is
  both the `update_plan` tool and the instruction to keep the session's plan current; it is for
  a lead, and a helper is never given it. A lead is `conversational`: it stays open for the next
  message.
  A host that already builds a Looms definition passes it as `definition` instead.
- **Tools** are marked as reading or writing. In a plan or a review, and always for an agent
  declared `readOnly`, an agent keeps only its reading tools. A host's own tool given as it is
  counts as one that writes; wrap it as `{ tool, access: 'read' }` to say it only reads. An agent
  holds the pull request tools (`shuttle.pulls`) only in a session with a repository to publish to.
- **Permissions go by the declaration, not the name.** A `readOnly` agent is refused on a vendor
  agent, which runs tools of its own. A member stops at the session's limit on model turns for a
  task (`turnLimited: false` exempts it); a lead has none.
- **Recruiting.** An agent declared with `recruit: true` holds `recruit`: it has the session
  start a helper with a fresh context for one task. The call answers at once, with
  `{ status: 'started', thread }`, and the helper works beside its recruiter, which goes on with
  its turn or ends it and reads what people say in the meantime. When the helper ends, the
  session passes what it ended with to the recruiter as a message that begins `[Report from`,
  which waits for the recruiter's turn and wakes it when it has none; a helper that failed
  reports why. The `bash` tool refuses a command that only sleeps for more than ten seconds, so an
  agent ends its turn to wait rather than hold it open where no report can reach it. A session runs at most eight such agents at once and refuses the next with a
  reason, as it refuses a request from anyone but its lead. A stop that reaches the lead cancels
  every agent it started, and those report nothing; one a person stopped on its own reports that
  it was stopped. A report with no lead to read it waits for the next lead. The recruiter says
  what the helper is for (`purpose`), which of its own tools the helper gets (`tools`, all of
  them when left out) and whether it only reads (`read_only`, which also leaves it without the
  shell). A helper's task reaches it in its recruiter's words. A helper holds only tools its
  recruiter was declared with, never `ask_user` or the pull request tools, is held to the
  session's permissions and the limit on model turns, and cannot recruit. It runs as an agent
  named after its recruiter, `coder-helper` here. A lead that recruits also holds one
  `recruit_<member>` tool per member of its team; a vendor member is offered while it is on the
  session's team in the agent picker and connected. A member a lead recruits takes
  `{ text, mode? }` as its input, is started and reports the same way. Only a lead recruits: a
  team is refused a member, or an agent that answers questions, declared with `recruit`, and an
  agent on a vendor harness cannot be declared with it. A recruiting agent that leads two teams
  leads the same members in both. A lead recruits through the session that started it, which
  hands it its own thread as `sessionThreadId` in its input: a lead built from a ready
  `definition` is handed it too, and can ignore it.
- **How messages arrive.** Every message goes to the lead as the person wrote it, without
  interrupting its turn, and waits for the lead while none is running. Nothing rewrites the
  brief. "stop" stops the work at once, a message a person addressed to an agent goes to that
  agent, and one they marked as a kind themselves is treated as that kind: a correction
  interrupts, and a question is answered beside the work by the team's `aside` when it declares
  one, and by the lead when it does not. A lead whose helpers are at work reads its messages as
  they come: it does not wait on them.
- **Which team.** A session starts on `defaultTeam`, which is the first of `teams` when left out,
  and keeps that team for its life: changing the default moves no session that is already open. A
  session with no team recorded, or on one the host no longer offers, runs on the default. A
  session on a pull request runs on the team named `review`: Shuttle's own reviewer unless the
  host declares a team with that name. Its lead takes the session's messages and is started again
  when it fails, as any lead is, once the pull request is checked out. `startHeadlessSession` takes a `team` for one session, and
  refuses a name the host does not offer.
- **Members.** The session follows each member on Shuttle's own loop that the lead hands work to,
  and each helper the lead recruits: it knows when each one ends, and a stop with no target
  reaches one. A vendor agent on the team is handed work but not followed this way.
- **Reflection.** A session reflects once, when it first goes quiet after a message beyond its
  goal: the lead has answered the latest message it was handed, nobody it handed work to is
  still working, and it has answered every report it was passed. A message that is only routed,
  with the lead still working on it, does not start it, and neither does a turn that was
  stopped. An answer to a helper's report is not an answer to a person. A session on a pull
  request does not reflect.
- **On a vendor harness.** In a session whose own harness is a vendor agent (`claude-code`,
  `codex`, …), that agent runs the lead's turns with tools of its own. A lead declared by its
  `instructions` has them sent to the vendor agent, ahead of Shuttle's standing ones, and is
  offered no tool that recruits. One built from a ready `definition` is sent only the standing
  ones, as before.
- Every agent the teams name is registered for every run, each name once, with the helper of each
  lead that recruits. Two different declarations under one name are refused when the host is
  resolved.

Three routes of the API carry a host's teams to a page:

- `GET /workspace/teams` lists the teams a new session can start on, each with its agents, and the default:
  every team the host offers but `review`, which only a pull request starts.
- `GET /sessions/{id}/agents` is the team one session runs on: its `name` and `label`,
  whether it has an `aside`, and its `agents`, each with a
  `name`, `label`, `description`, `harness` and a `role`: `lead`, `member`, `helper` (what a lead
  that recruits starts), `aside` (who answers beside the work) or `reviewer` (the lead of a
  session on a pull request).
- `POST /workspace/sessions` takes an optional `team`, and refuses with a 400 a name the host
  does not offer for a new session. Left out, the session starts on the default.

The session's work projection labels agents the same way: a team's lead has the role `lead`
there, the agent that answers beside the work `aside`, and everyone the lead hands work to
`member`, whatever the team calls them.

A session records `shuttle.agent.spawned` for each agent it starts itself, on every team: the
`childThreadId`, the `agent` (the name it was declared under) and its `role` (`lead`, `reviewer`,
`aside`, `helper` or `member`). A lead's carries its `generation` and the `reason` it was
started; whoever answers a question beside the work carries the `messageId` it answers; a
`helper` or `member` the session started for its lead carries the `toolCallId` of the call that
asked for it, the `recruiter` (the lead's thread) and the `output` that call was answered with.
Each `agent.reply` is followed on the same thread by `shuttle.agent.replied`,
which repeats its `turn`, `status` and `replyTo` beside the `threadId`.

Recruiting adds three events, all on the session's own thread:

- `shuttle.helper.requested`: an agent asked for one (`toolCallId`, `recruiter`, `agent`, `task`,
  and the `input` the agent is started with).
- `shuttle.helper.refused`: the session did not start it, with the `error` the call was answered
  with.
- `shuttle.helper.reported`: an agent the session started ended and its report was passed on
  (`childThreadId`, `recruiter` as the thread it went to, `agent`, `toolCallId`, `status` of
  `completed`, `failed` or `stopped`, and the `messageId` of the message that carries it). The
  report itself is the `agent.steered` with that `messageId` on the recruiter's thread.

A session with a helper at work, or with a report it has not passed on yet, reads as working.

Stopping the lead stops what the session started for it. `POST /sessions/{id}/stop` and
`stopHeadlessSession` send the session `shuttle.turn.stop.requested` (with the stopped `threadId`,
or none for the whole session) beside Looms' `agent.turn.stopped`. When it names the lead or
nobody, the session cancels every helper and member at work, passes on no report from them, and
starts nothing the lead had asked for until the lead is handed its next message. A host that
stops an agent by signalling `agent.turn.stopped` itself sends `stopRequested` with it.

### Subscription sign-in

A person can run their sessions' vendor agents (Claude Code, Codex, Cursor, Antigravity) on their
own subscription. They sign in to the agent itself, with the vendor CLI's own flow run in a
sandbox, and Shuttle keeps the sign-in for their turns. A host turns this on by mounting
`connectionsApi` from `@swirls/shuttle/engine` beside the other modules, and says which agents it
offers on its `ShuttleHost`:

```ts
import { connectionsApi, serveShuttle, type ShuttleHost } from '@swirls/shuttle/engine'
import { shuttleApiModules } from '@swirls/shuttle/engine/worker'

const host = (env: Env): ShuttleHost => ({ env, harnesses: ['claude-code', 'codex'], ports })

const shuttle = serveShuttle(host(env), { modules: [...shuttleApiModules, connectionsApi()] })
```

- **Which agents.** `ShuttleHost.harnesses` lists the vendor agents people may use, in one place
  for every route. One left out cannot be reached: the listing leaves it out; signing in, listing
  models and disconnecting answer 404; setting it as a session's harness, the default harness, on a
  team or choosing its model answer 400; a headless start naming it is refused; and a turn on it,
  however it was set, answers that it is not offered and runs nothing. Shuttle's own loop is always
  offered. Left out, every agent Shuttle can sign in to is offered. Give the same `ShuttleHost` to
  the run object, so turns see the same list.
- **The defaults for new sessions.** Changing a session's agent or team in the composer also makes
  it what new sessions start with, for the whole workspace. A host where people may not change
  that sets `lockSessionDefaults: true` on its `ShuttleHost`: `PUT /workspace/connections/default`
  then answers 403 to everyone, the listing says `defaultsLocked: true`, a session's model choice is
  not remembered as the workspace's starting model, and the parts change only
  the session (the new-session form's `useDefaultHarness().save` saves nothing, so a host with such
  a form starts the session on the picked agent itself). Left out, anyone may change them.
- **The key.** A finished sign-in is stored encrypted on the organization's workspace run, with
  `SHUTTLE_CREDENTIALS_KEY`, a long random secret in the host's environment. Without it the listing
  says sign-ins cannot be stored and signing in is refused.
- **A person.** Every sign-in belongs to one person, so the `identity` port has to resolve the
  request to a person. Every connection route answers 403 to an organization's service, which has
  no sign-ins of its own.
- **Where sign-in happens.** Sign-in needs sandboxes that run in containers. Where each person has a
  sandbox of their own (Daytona, Archil), they always sign in in it (`user:<org>:<user>`), the
  sign-in stays on its disk, and Shuttle only records that they connected. Elsewhere the sign-in
  runs in a sandbox kept for the person in that organization (`connections:<org>:<user>`), and its
  files are stored and placed in each of the person's turns. A person's own sandbox or machine
  (`user:` and `local:` names) runs only that person's turns and work: a turn the port gives to
  anyone else, an organization or nobody included, is refused there, and while one person's agent
  is working in their sandbox anyone else's turns wait, are told whom the session is working for,
  and change nothing: the session keeps its sponsor and its place. Tools, setup and publishing for
  anyone else run in the sandbox the session was bound to. Whether that agent is still working is
  only looked up, never by waking or creating the person's sandbox: one that is not running has no
  agent running. A turn left pending by a run the sandbox no longer has does not hold the session,
  and one whose sandbox cannot be asked (a provider error, a removed account) holds it for at most
  10 minutes from when its run was started or last seen running. Moving a session's work leaves the old sandbox's worktree where it was.
- **A sandbox several people share.** Each turn of an agent that signs in with files gets a home
  directory of its own in the sandbox (`~/.shuttle/homes/<run>`, with the vendors' config
  variables such as `CLAUDE_CONFIG_DIR` and `CODEX_HOME` moved into it). Its sign-in is placed
  there, the agent runs there, the refreshed sign-in is read back from there and stored for that
  person only, and the directory is removed when the turn is over: it finished, was stopped (the
  agent is stopped first), or could not start. A turn whose reading of the agent failed part way
  leaves the agent working in its home, and the retried turn rejoins both. Homes whose run has
  stopped and gone quiet for 30 minutes, such as those left by a Worker that went away mid-turn,
  are removed when the next turn in that sandbox starts. A run counts as alive only in the boot of
  the machine it started in and with the start time its process had at launch, so a pid reused
  after a restart (a container's too, which keeps the host's boot id) is not taken for it, and
  nothing is removed through a link at `~/.shuttle/homes`. A sandbox stopped mid-turn for longer
  than those 30 minutes can
  lose the sign-in the agent refreshed during the turn; the person then signs in again. Only variables that point into the home
  directory move: a session environment value such as `CODEX_HOME=/elsewhere` stays where it
  points and is shared by every run in the sandbox. Two people's turns at once never see or
  overwrite each other's files through their homes. A turn for someone who has not
  connected the agent stops before the agent starts. The agents still run as the same user in one
  machine, so while two turns run at once an agent that goes looking can read the other's home:
  give people whose sign-ins must stay apart sandboxes of their own.
  The agent's conversations (`~/.codex/sessions`, `~/.claude/projects`) outlive the turn. Each
  person's in each session are kept apart, in a directory of their own under
  `~/.shuttle/conversations`, and linked into the home of each of their turns there. They hold no
  sign-in, and go once nobody has gone on with them for 30 days. An agent that finds no
  conversation of its own, as after another person's turn or in a new sandbox, starts one and is
  given a recap of what was said in the session.
- **The page.** The parts read `GET /capabilities`. On a host that does not mount the module they
  show no agents to connect, the message box never waits for a sign-in, and the agent picker
  offers Shuttle's own loop alone. `ConnectionsPanel` is the page that signs in; a host with a page
  of its own builds it from `useSignIn` and `SignInProgress`. `setupHint` on `ConnectionsPanel` is
  shown when the backend cannot take sign-ins yet, in the host's own words.

## Showing a session

The page is built from the parts in `@swirls/shuttle/react`, pointed at the Worker that serves the
API:

```tsx
import { createShuttleHost, Shuttle } from '@swirls/shuttle/react'

const host = createShuttleHost({
  baseUrl: 'https://engine.example',
  headers: () => ({ authorization: `Bearer ${token()}` }),
})

<Shuttle.Provider host={host} router={router} identity={identity}>
  <Suspense>
    <Shuttle.Session id={runId} readOnly>
      <Shuttle.SessionHeader />
      <Shuttle.Conversation />
      <Shuttle.Artifacts />
    </Shuttle.Session>
  </Suspense>
</Shuttle.Provider>
```

- **Credentials.** `headers` is asked before every request that can carry one (the API, signals,
  a run's log, an upload) and added to it. When the backend is on another origin the parts also ask the browser
  to send its cookie. An image, a download and a terminal are addresses the browser opens by
  itself: they carry no header, so they need the cookie.
- **A terminal without a cookie.** A host that signs requests with a ticket and keeps no cookie
  gives `socketParams`, which is asked each time a socket's address is made and added to its
  query: `socketParams: () => ({ ticket: token() })`. The backend reads it where it reads the
  header. An address is logged along the way, so the ticket must be short-lived and good for
  nothing else.
- **A live log across origins.** A run's live log is a WebSocket, which carries no header. When
  the backend is on another origin the parts ask it for a read grant for each run
  (`POST /runs/:id/grant`), open the log with it, and renew it before it runs out. The backend
  gives grants when it is served with a `grantSecret`. `grants` on `createShuttleHost` turns
  this on or off by hand.
- **What is mounted.** The parts read `GET /capabilities` and leave out what the backend does not
  serve: no Terminal tab without `terminalApi` and no Media tab without `assetsApi`. Without the
  `previews` port the Browser tab shows only the workspace's HTML files. The answer is kept for as
  long as the page is open; a read that failed is not, and is tried again. An artifact type of the
  host's own says what it needs with `needs: ['<module name>']`, and is left out the same way until
  the host mounts that module.
- **Browser context.** Serve the [Quilt bridge](../packages/quilt/README.md) on sandbox
  preview origins to enable annotations, screenshots and diagnostics: on Workers,
  `quiltPreviews` from `@swirls/shuttle/quilt/worker` serves it and adds it to framed preview
  pages. The Browser artifact
  connects to it automatically. A workspace HTML file needs nothing from the host: the parts
  inline the bridge into a sandboxed frame with `quiltDocument`. A mounted, editable `Shuttle.Composer` receives the draft,
  including when the host supplies `send`. Screenshot uploads require `assetsApi`. Vendor agents
  get an `inspect_browser` tool: the question reaches the browsers that have the session open as
  the live `shuttle.browser.requested` event, and the first one showing the page answers through
  `POST /sessions/{id}/sandbox/browser-answers`. A host with no Browser tab of its own passes
  `browser: false` to `runVendorTurn`, so its agents are not offered a tool nobody answers.
  Shuttle's own agents (the engineer, its helpers and the reviewer's workers) have the same `inspect_browser` tool and
  send the same event, under a run key of the session kept for them. The route hands an
  answer under that key to the session's run, where the call waits, through
  `ShuttleRun.answerBrowserQuery`; their tool cannot ask for a screenshot.
- **Unattended preview browser (`browse_preview`).** For QA or verification sessions where nobody
  has a Browser tab open, Shuttle ships `browse_preview` on both native Shuttle agents
  (`ShuttleToolbox.previewBrowser`, marked `read` so `readOnly` QA agents can hold it) and vendor
  agents (`ShuttleHost.previewBrowser` or `defineShuttleAgent({ previewBrowser })`, served over
  Shuttle's stdio MCP server with inline PNG screenshots). It drives `agent-browser` inside the
  sandbox against loopback preview addresses only (`localhost`, `127.0.0.1`, `[::1]`, optionally
  narrowed to `allowedPorts`), with a browser for each agent of the session so that agents working
  at once do not change each other's page, framing page output inside `<preview_data>` tags and adding a
  `together` action for concurrent loopback submissions. Sessions that use it run on an image
  built with `packages/sandbox/Dockerfile.browser` (selected per session via `ARCHIL_SANDBOXES` on
  Archil or `MICROSANDBOX_SANDBOXES` on local `microsandbox`) or a local machine with
  `agent-browser` installed; set `SHUTTLE_BROWSER_ENGINE=obscura` in the sandbox to benchmark
  Obscura in place of Chromium.
- **The session's team.** The parts read `GET /sessions/{id}/agents` once a session has started
  and show each agent as its team declares it: a thread is named by its agent's `label`, with a
  number when the agent runs more than once (`Helper 2`), and described by its `description`. A
  thread running something no team declares, or one shown before the team is known, is shown by
  its definition's name. `useSession()`
  gives the team as `team`.
- **How an agent is drawn.** `agents` on `createShuttleHost` gives a host's own agents an icon
  and a colour, by the name each was declared with:
  `createShuttleHost({ agents: { coder: { icon: Wrench, tone: 'text-route-task' } } })`. An
  agent left out is drawn by what it is on its team.
- **What the message box offers** follows the team. There is no kind to pick, and a sent message
  shows only who it went to; with an `aside` on the team the box offers "Ask without interrupting", which sends
  that one message as a question to be answered beside the work. A message can be addressed
  with `@` and the name of one of the team's members, or the first word of a name with more than
  one (`@claude` for `claude-code`).
- **Starting a session.** `useStartTeam()` reads `GET /workspace/teams` and holds the team a new session
  is about to start on; `<TeamPicker start={...} />` lets a person choose, and draws nothing
  where the host offers one team. `startWorkspaceSession` takes the choice as `team`, and
  `teamSummary(team)` says in two sentences how the team takes messages and who does the work,
  for a page that explains it.
- **A preview outside a session.** `Shuttle.PreviewFrame` shows any page on a preview origin
  that serves the Quilt bridge, with the Browser tab's tools (inspect, comment, draw, browse,
  screenshot), which come out when the person presses Comment, and its fit, tablet and phone widths, and needs no session, backend or
  `Shuttle.Provider`, only a `TooltipProvider` from `@swirls/shuttle/react/ui`.
  `onSend(text, image)` gets what the person sends: their numbered marks with each element's description and
  comment, the page data they chose, and a PNG when the screenshot stays attached; returning
  `false` keeps the marks. `width` controls the width (with `onWidthChange` the size buttons
  stay), and `toolbar` puts the host's own controls above the page. A host with a protocol of
  its own gives `messageSchema` (any [Standard Schema](https://standardschema.dev), such as a
  zod schema) and `onMessage`, which hears only the frame's messages from `src`'s origin, and
  posts with `post` on the `ref` handle, which reaches the page only while it is on that origin.

  ```tsx
  <Shuttle.PreviewFrame
    ref={preview}
    src={previewUrl}
    onSend={(text, image) => addToMessage(text, image)}
    messageSchema={pageMessage}
    onMessage={(message) => setPath(message.path)}
  />
  ```

  A page that has an HTML file's contents and no server gives `file={{ name, html }}` in place of
  `src`: the file is shown in a sandboxed frame with Quilt built in, and may load only what it
  carries inline. `post` and `onMessage` are for a `src` page.

- **A page an agent opens.** The Browser artifact is a session's preview. When an agent opens a
  page with `open_preview` (a server in the sandbox, or an HTML file in the worktree), a Browser
  tab opens on it by itself, and the same tab follows when the agent opens another. A browser tab
  the person pointed somewhere themself is left alone, and one they close stays closed until the
  next page. A file is read again as the session works, except under a person's marks: the page
  stays as it is while they are marking it, and says when there is a newer one.
- **Bringing an artifact forward.** `focusArtifact={{ kind, target? }}` on `Shuttle.Session` opens
  that artifact in the pane: the page a link named, or a tab a button of the host's own shows.
  Each new object asks again. A person who arrives with one stays on it, whatever pages were
  opened before they came.
- **Opening things somewhere else.** `onOpen` on `Shuttle.Session` is told what a person asked to
  see, an artifact or an agent's events, and the session then opens no tab or pane of its own. See
  "Where things open" in [Composing Shuttle's parts](parts.md).
- **One artifact on a page that is not a session view.** `Shuttle.Artifact` shows one of a
  session's artifacts, by its `kind`, with no tabs and no session around it. It needs
  `Shuttle.Provider` above it and no `Shuttle.Session`. A `browser` left without a `target`
  follows the pages the session's agents open, and offers a choice between them once there are
  several. `toolbar` is the bar over it: left out, `<Shuttle.PageBar />`, which names the page and
  has its controls beside the preview tools (`name={null}` leaves the name out);
  `<Shuttle.BrowserBar />` has an address to type, and goes with `empty={<Browser.Start />}`, which
  asks what to open; a bar of the host's own is put together from `Browser`'s parts
  ([Composing Shuttle's parts](parts.md)); and `null` is none. What a person marks on
  the page goes to `onSend(text, image?)`, which is the host's to hand on: to a message box of its
  own, or to an agent of its own that talks to the session. Left out, the page can be marked and
  nothing can be sent. `onMarks(marks)` is told the marks as they are made (`text`, `count`, and
  the `image` of a drawing once it is captured; null when none are left), so a message box can send
  them with whatever the person says next and then call `marks.clear()`. `empty` is what stands there before there is a page, `readOnly` leaves out
  what would change the session, and `artifactTypes` brings the host's own kinds.
  `previewAddress(target)` turns a page from the session's progress into a `target`, and
  `previewUrl(port, label, host, backend)` is the address of a sandbox port, for a host that
  frames it itself.

  ```tsx
  <Shuttle.Provider host={host} router={router} identity={identity}>
    <Shuttle.Artifact
      id={runId}
      kind="browser"
      toolbar={<Shuttle.PageBar name={null} />}
      onSend={(text, image) => addToMessage(text, image)}
      empty={<p>Your page is on its way.</p>}
    />
  </Shuttle.Provider>
  ```

- **Several of them in one pane.** Draw one `Shuttle.Artifact` for each and keep the ones out of
  sight mounted, with `visibility: hidden` rather than `display: none`: a browser keeps its page,
  its size and a person's marks while the plan is shown. `kind="plan"` is the session's steps, live, with
  how many are done; `planStanding(plan.items)` gives the same count for a tab's label.
- **Where a session stands, as one value.** `useRunProgress(runId)` gives the session's
  `SessionProgress` on any page under `Shuttle.Provider` (see "Following a session's progress"):
  its activity, open question, pull requests and changes, opened pages, agents and plan, live.
  Inside `Shuttle.Session` a part reads the same with `useSessionProgress()`. Each part of the
  snapshot keeps its identity until it changes, so an effect can depend on `progress.plan`
  alone. The conversation links a message to the pages its agent opened before writing it, and
  falls back to the ports the message names in words for an agent without the tool.

  ```tsx
  function Plan({ runId }: { runId: string }) {
    const { plan } = useRunProgress(runId)

    return plan.items.map((item) => <Step key={item.id} title={item.title} status={item.status} />)
  }
  ```

- **What a session is doing, a step at a time.** `useRunSteps(runId, limit?)` gives the last few
  things the session's agents did, live and oldest first, each as an `id`, a `status` and a short
  `label` such as "Editing index.html" or "Running a command". It is for a page that waits on a
  session and wants to say what is going on in it, and needs only `Shuttle.Provider`.

- **Watching only.** `readOnly` on `Shuttle.Session` shows a session without the means to change
  it: `Shuttle.Composer` draws nothing, and questions and proposals are shown and cannot be
  answered. The parts also leave out stopping an agent, interactive terminals, changing files in
  the workspace, changing agent permissions and submitting a review. An artifact type of the
  host's own is given `readOnly` and decides what that means for it. This is what the page
  offers and no more: the backend still has to refuse a watcher on every request, and a signed
  ticket already handed out is good until its own expiry.
- **Inside a page of the host's own.** `Shuttle.SessionLayout` is Shuttle's arrangement of the
  parts: the panes dock where there is room, are dragged, shown and hidden, and the command
  palette finds the rest. A host takes it and says what differs, in place of putting the parts
  together by hand:

  ```tsx
  <Shuttle.Session id={runId} onActivity={setActivity}>
    <Shuttle.SessionLayout
      agents={false}
      events={false}
      header={<MyHeader />}
      shortcuts={false}
      composer={<Shuttle.Composer send={carryOn} disabled={false} />}
    />
  </Shuttle.Session>
  ```

  `agents` and `events` leave those panes out. Where the session's area is under 980 CSS pixels
  wide the agents pane has no room to dock, and the header has an Agents button in its place:
  choosing a timeline there closes the picker and shows that conversation. `header` is what stands
  in the header's place: one put together from `Header`'s parts, or `null` for a page with a header
  of its own. The buttons that show the panes are in Shuttle's, so another brings its own, with
  `useSteadySession().panes`. `shortcuts={false}` is for a page whose own keys are the same
  ones (⌘K, ⌘J); everything stays reachable from Shuttle's header. `composer` is what stands in the
  message box's place.

- **Messages that go through the host.** `send` on `Shuttle.Composer` sends a message in place of
  the session's own route, for a host whose messages reach the session through something of its
  own. The box, its files and its `@` picks stay as they are, and a message `send` rejects is
  handed back to the box with the reason. `disabled={false}` keeps the box open on a session
  whose run has ended, when `send` is what carries it on.
- **What the session is doing.** `onActivity` on `Shuttle.Session` is told `working`,
  `needs_input`, `idle` or `error` once the session's log has been read, and again whenever it
  changes, so the page around the session can say where it stands without a part of its own to
  read it.
- **What the message box does by itself.** It keeps what is being written for each session in
  this browser (`shuttle.composer-drafts` in local storage), so it is there after leaving the
  page and coming back. Up in an empty box brings back the last message the reader sent, and Up
  again the one before. While an agent is in the middle of a turn and nothing is written, Send
  is a stop button; `stop={false}` on `Shuttle.Composer` leaves that out for a page that stops the
  session some other way. `context` is what stands under the box on the left, and `null` leaves it
  out: with one model and no other agents to offer, the box then has no line under it.
- **A part of your own that does not draw with every word.** `useSession()` gives the whole
  session, and a part that reads it draws again with every word an agent writes. A part that
  shows neither the turns being written nor the raw log (a status, a title, a toolbar) reads
  `useSteadySession()`, which changes only when the session records something. The turns being
  written are `useStreamingTurns()`.
- **Who is signed in.** `identity.tenant` names the person, their organization and the
  organization's runs. A host that serves `GET /me` reads it from there. One that serves sessions
  only builds it with `sessionTenant` from `@swirls/shuttle/api`, which knows how Shuttle names
  runs: `sessionTenant({ user: { id, name, email }, orgId })`. It gives `role` as `member` unless
  told otherwise, and takes `runNames` when the engine renames its runs with
  `SHUTTLE_WORKSPACE_RUN_ID` or `SHUTTLE_PLAYBOOK_RUN_ID`.
- **No pull request inbox.** A host that keeps none gives `identity.tenant.runs.pulls` as `null`,
  and the parts that read it show nothing from it. `sessionTenant` does.

### Looking at a session without a backend

`createSessionReplay` is a backend that plays a recorded session, for working on a page that
shows one: its layout, a part of your own, how it looks while an agent is writing. It gives the
host a `fetch` and the run store's options, and nothing else about the page changes.

```tsx
import {
  createSessionReplay,
  createShuttleHost,
  readReplay,
  sessionReplayAnswers,
} from '@swirls/shuttle/react'

import recorded from './recording.json?raw'

const replay = createSessionReplay({
  runId: 'o-acme-replay',
  events: readReplay(recorded),
  from: 'start', // or 'end' for a finished session, or milliseconds into it
  speed: 2,
  answer: sessionReplayAnswers,
})

const host = createShuttleHost({ fetch: replay.fetch, runStore: replay.runStore })
```

A recording is a list of `{ at, type, payload, threadId, ephemeral }`, `at` being milliseconds
from the session's start. The replay serves the session's log and its live stream from it, takes
a message from the message box (`onSay` says what the session records in answer), and ends an
agent's part of the recording when it is stopped. `answer` answers everything else the parts
ask for; `sessionReplayAnswers` has an answer for each thing a session's own parts ask (the
session's team is Shuttle's own engineer, which the recordings were made with), and a request nothing answers is a 404. `replay.position()` and `replay.duration` say how far in it is,
and `replay.finish()` plays the rest at once.

`examples/custom-ade` plays one (`?replay=start`), and
`packages/engine/scripts/record-session.ts` is how its recording was made: the session module
run in memory with a scripted agent, so the log is the engine's own.

## Host ports

A port is a small interface. Leave it out and Shuttle does what it does standalone.

| Port           | Decides                                                                                   | Standalone                                             |
| -------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `identity`     | Who a request acts for: a named person, or an organization acting through a service.      | The signed-in person.                                  |
| `sessionStart` | Whether a session may start, for a person's start, an automatic review, or a host's.      | Every start is allowed.                                |
| `credentials`  | Whose credential a vendor agent turn runs on, and the API keys the host holds.            | The person it works for, on their own sign-in.         |
| `approvals`    | How long an approval waits before a decision is refused, and whether the host decides it. | A person decides, whenever they do.                    |
| `git`          | A token for one GitHub repository at one access, and the user token.                      | Shuttle's own GitHub App, narrowed per repository.     |
| `githubPeople` | A GitHub token that acts as one of the host's people, to open a pull request as them.     | None: the App opens every pull request.                |
| `store`        | The git store that keeps session work: a remote per purpose, reads, and publishes.        | Code Storage on `PIERRE_ORG` and `PIERRE_PRIVATE_KEY`. |
| `snapshots`    | A repository's files at a commit, for a sandbox with no machine.                          | GitHub through `git`, a store through `store`.         |
| `environment`  | The values of a session's environment variable names, when a process of it starts.        | None: the names get no values.                         |
| `skills`       | The skill bundles a session gets, copied into its sandbox. See [skills](skills.md).       | None: sessions have no skills.                         |
| `llm`          | The model adapter Shuttle's own agent loop calls.                                         | OpenRouter, with Shuttle's model picker.               |

Shuttle's own adapter stops a model that thinks for 16,000 characters without replying and has it
answer from what it had settled, except on models it runs at high effort. An adapter given as `llm`
is used as it is. Wrap it in `boundedThinking` from `@swirls/looms/agent` to do the same.

### Repositories and the three repository ports

A host names every repository a session works in with one record, `RepoRef` (from
`@swirls/shuttle/engine` or `@swirls/shuttle/core/repo-ref`, with a zod twin `RepoRefZ` in
`@swirls/shuttle/api`):

```ts
const repo: RepoRef = {
  id: 'repo_1', // the host's own id; every lookup uses it
  dir: 'shop', // the checkout directory, and its part of every path and branch
  label: 'acme/shop', // what people read
  defaultBranch: 'main',
  private: true,
  origin: {
    kind: 'github',
    owner: 'acme',
    name: 'shop',
    repositoryId: '42',
    installationId: 7,
  },
  store: { repoName: 'acme/shop' }, // the host's name for it in its git store, or null
  hostRef: null, // opaque to Shuttle, handed back to the host's ports
}
```

`origin` says where the repository is read from and where its changes go: `github`, `store` (it
lives only in its git store) or `demo`. `decodeRepoRefs` checks a list and refuses a
repeated `id` or `dir`; a session whose repositories cannot be read fails when it starts. Records an
earlier release persisted are read with `repoRefFromLegacy`, and never written again.

Shuttle derives no store name, organization or token from a `RepoRef`. It asks the host's ports:

- `git.repoToken({ runId, repo, access })`: a token for that one GitHub repository, `read` for
  clones, tarballs, refs and pull request reads, `write` for commits, pull request writes, reviews
  and comments. It is asked for on every call and never cached. `installationToken` is only for a
  host's own installation-level calls (listing an installation's repositories); without it they are
  refused.
- `store` (`StoreAccess`): the git store for `repo.store`. See "Git stores" below.
- `snapshots.snapshot({ runId, repo, sha })`: the repository's text files at `sha`, or at its
  default branch's head, for the memory workspace. `defaultSnapshotSource(env)` reads GitHub
  through `git` and a store through the store's reader.

### Git stores

A git store keeps a repository's session work between sandboxes and, for a repository whose origin
is `store`, the repository itself. Any git host can be one; the port is `StoreAccess`
(`@swirls/shuttle/engine`):

```ts
interface StoreAccess {
  readonly movesBranches: boolean
  sessionRefs(runId: string): { readonly push: string; readonly read: string }
  remote(request: StoreRemoteRequest): Promise<StoreRemote>
  reader(request: { runId: string; repo: RepoRef }): Promise<StoreReader>
  publish(request: StorePublishRequest): Promise<StorePublished>
}
```

- `remote({ runId, repo, purpose, branch })`: for `read` (a snapshot or a clone), `session` (save
  the session's work) or `publish` (one branch), a smart-HTTP URL with no credential in it, the
  headers that authenticate to it, when they expire, and the refs the purpose may write.
- `reader`: what Shuttle reads without waking a sandbox (a ref's head, a commit, a tree, a file, a
  diff between two commits), for the Files and Changes tabs of a sleeping session, a snapshot, and
  the checks before a publish.
- `publish`: one commit of a layer's files on its base, and its branch pointed at it, moved only
  from where the caller saw it. No other ref moves.
- `sessionRefs(runId)`: where a session's saved work goes, as named on the session remote and as
  the reader names it.

Two implementations ship:

- `gitRemoteStore(options)`, for **any plain smart-HTTP git remote**. A host that fronts its git at
  its own domain, with its own short-lived tokens, passes:
  - `remote(request)`: its URL for the repository (`https://git.example.com/acme/shop.git`), the
    headers (`{ Authorization: 'Bearer <token>' }`), `expiresAt`, and `writableRefs`: nothing for
    `read`; the session's refs for `session` (`refs/heads/sessions/<runId>/*` by default); exactly
    `refs/heads/<branch>` for `publish`. An answer that may not write what its purpose needs is
    refused. The session's refs must take any update: each save replaces them.
  - `movesBranches`: whether the remote accepts a push that moves a branch to a commit that does
    not descend from it. When it is false, a layer published again on a new base goes to a fresh
    branch (`<branch>-2`, `-3`, …) and the old branch is left as it was; Shuttle never force-moves
    a branch on such a store.
  - `sessionRefs` (optional): the prefix for session work, such as a hidden
    `refs/shuttle/sessions/<runId>/` when the host keeps work it never mirrors out of `refs/heads`.
  - `git`: a `GitRunner`, where Shuttle runs plain git for the store's reads and publishes (a
    cache per remote under its `root`). `sandboxGitRunner(host)` runs it on any `SandboxHost`.
  - `reader` (optional): the host's own read API, used in place of reading with git.
- `codeStorageStore(tokens)` for Code Storage, on `CodeStorageTokens` (a token per repository and
  purpose, which a host may sign itself). Session work goes to Code Storage's ephemeral namespace
  on a token that may push only that session's branches; publishing commits through its API.
  `keyCodeStorageStore(env)` signs with `PIERRE_ORG` and `PIERRE_PRIVATE_KEY` and is the standalone
  default.

Both pass one contract suite (`packages/git/src/store/testing/contract.ts`): the generic one
against a bare repository served over smart HTTP on the test machine, Code Storage against a fake
of its API.

### Credentials never on a command line

Every git command Shuttle runs with a credential, in a sandbox or a runner, gets it through that
command's environment: `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>` carrying
an `http.<origin>/.extraHeader` (`gitAuthEnv`). It is sent only to the remote's origin, and is never
an argument (which a machine's process list shows), in a URL, or in a repository's `.git/config`.

### Checking out repositories on other machines

`checkoutRepos(host, repos, { root })` (`@swirls/shuttle/engine`, from `@shuttle/sandbox/checkout`)
makes working copies on any `SandboxHost`, the same function sessions use:

```ts
await checkoutRepos(host, [
  {
    url: 'https://git.example.com/acme/site.git',
    headers: { Authorization: `Bearer ${token}` },
    branch: 'main', // or null to check out `commit` detached
    commit: null, // or a sha; with `branch`, the branch points at it
    path: 'repos/site', // under `root`, default /workspace
    depth: 'shallow', // or 'full'
    submodules: false,
    lfs: false, // true needs git-lfs on the machine
  },
])
```

It answers each working copy's path and commit, fetches into a working copy that is already there
instead of cloning again, and fails with a `CheckoutError` (`missingCommit` set when the commit
asked for is not in the repository).

### Where changes go

A session's published layers go through a `ChangeHost` (`@swirls/shuttle/engine`), chosen per
repository by `changeHostFor(env, repo)`:

- `githubChangeHost(env)` for `origin.kind === 'github'`: one commit per layer through the Git Data
  API and a pull request per layer, based on the layer below's, with a native GitHub stack when a
  stack has two or more. Its tokens come from `git.repoToken(write)`.

### Who a pull request is by

Shuttle makes a pull request's commits itself, with the token from `git.repoToken(write)` and no
author, so GitHub credits them to whoever that token belongs to: the App, which GitHub also signs
them as. The person behind a pull request is whoever opens it, and GitHub credits a squash merge
to the opener, adding the commits' author as `Co-authored-by`.

- **Opened by the person who approved it.** The publish card offers "Open as" to someone the host
  can act as on GitHub, and it starts on them. The pull request is then opened with
  `githubPeople.tokenOf(userId)`, their own token, and a squash merge is theirs with the App as
  co-author. Someone who chose this and cannot be acted as, or whom GitHub refuses, gets an error
  naming the reason: the App never opens it in their place.
- **Opened by the App.** When they choose Shuttle, when they have no GitHub account connected,
  when the host supplies no `githubPeople`, and whenever the host's approval policy decided the
  gate (no person approved it). A squash merge is then the App's alone.
- **An existing pull request keeps its opener.** GitHub fixes it when the pull request is opened,
  so a later push to it, by anyone, changes nothing.

`git.userToken()` is only a fallback for reading pull requests where the App lacks a scope. It
never opens one. Shuttle's own app supplies `githubPeople` from the GitHub tokens its sign-in
keeps; `GET /sessions/{id}/pull-request/opener` tells the card who the person asking is on GitHub.

Someone the host has no token for is told Shuttle will open the pull request, with a link to
connect GitHub. That link goes to the `github` destination of the host's router, so a host that
supplies `githubPeople` makes that destination a place where a person can connect their own
GitHub account.

- `storeChangeHost(store)` for `origin.kind === 'store'`: one commit per layer on its branch in the
  repository's store, through `store.publish`. A re-published layer moves only its own branch back
  to its new base where the store moves branches, and goes to a fresh branch where it does not (the
  commit's answer names the branch). A file written under a path that is a file at the base is
  refused. The change is the branch itself: its review is `{ kind: 'branch' }`, and it is recorded
  on no pulls run.

The demo repository has nowhere to publish. Only pull requests are recorded on the organization's
pulls run.

A host can name the branches a session publishes with `changeBranches: { prefix }` on the headless
request: layer n of a repository's first stack is published on `<prefix>-<n>`, and of its stack s
after that on `<prefix>-<s>-<n>`. Without it each layer is published on its local branch
(`shuttle/<runId>/<dir>`, …).

No store repository is ever made by a session. A repository whose `store` is null has nowhere to
keep work between sandboxes: moving or saving such a session is refused with "this repository has
nowhere to keep session work". Only the seeded demo repository gets a scratch repository of its
own (`SCRATCH_STORES`, by default on Shuttle's own Code Storage key when it is configured).

`serviceIdentity({ token, service })` is a ready identity for a host calling over HTTP: it presents
a shared secret and names who it acts for in `x-shuttle-org` (and `x-shuttle-user` for a person).

`sessionStart` is asked before every session: one a person starts in the app (`person`), a review
Shuttle opens by itself (`auto-review`), and a host's own (`host`, with the metadata it gave). A
host's start repeated with the same `idempotencyKey` is the same session and is not asked again, so
a port that counts starts counts each session once.

A turn runs on the credential of the person it is working for, and never on another person's. The
`credentials` port says whose that is (that person, an organization, or nobody) and may supply API
keys for them as environment variables (`apiKeys`). A person's sign-in with a vendor stays in
Shuttle's own encrypted store, in the organization's workspace run, and is only ever placed in that
person's turns: a port cannot read it, hold it, or supply one. An organization has API keys or
nothing. `modelKey` is the same for Shuttle's own agent loop: the OpenRouter key a run's model calls
use, so the organization it works for pays; without one the run uses the deployment's
`OPENROUTER_API_KEY`.

With no key from either, and no adapter from the `llm` port, Shuttle's own loop cannot run. A turn
on it says that it needs a model key and runs nothing, switching a session or the default for new
sessions to it answers 400 with the same words, and the agent picker shows it as needing a key
(`unavailable` on `GET /sessions/:id/llm-model`). Shuttle never answers from a placeholder by
itself. For development with no key, `SHUTTLE_LLM=stub` in the environment has the loop echo each
message instead; never set it where people work.

`ownerOf` is asked once for each vendor turn and may answer with a promise, for a host that has to
look something up to decide. Its request carries the run, organization and agent (`harness`), the
person the session works for (`sponsorId`, null when nobody has asked or when an organization's
service sent the message), and the agents that person has connected with Shuttle
(`sponsorConnected`). A host that pays for whoever has not connected the agent answers:

```ts
const credentials: CredentialPort = {
  ownerOf: ({ sponsorId, sponsorConnected, harness, orgId }) =>
    sponsorId !== null && sponsorConnected.includes(harness)
      ? { kind: 'person', userId: sponsorId }
      : orgId === null
        ? null
        : { kind: 'organization', orgId },
  apiKeys: async ({ owner, harness }) => (owner.kind === 'organization' ? keysFor(harness) : null),
}
```

Where each person has a sandbox of their own, the same port decides where a session works, for the
session as a whole: it works in the sponsor's own sandbox when `ownerOf`, asked about the session's
own harness, names that person, and in the sandbox it was bound to otherwise (an organization,
nobody, or no sponsor). The session's own harness can be `shuttle`, Shuttle's own loop: the port is
asked about it too, and only an answer naming the person puts the session in their sandbox, so the
host above keeps a session on Shuttle's own loop out of people's sandboxes. Shuttle's own port
names the sponsor for every harness, so there every session works in its sponsor's sandbox.

That decision is made once for each pair of sponsor and session harness, by whichever comes first:
the session's own turn, which asks before it is placed (on a session's first turn too, once its
harness is pinned), or anything else that needs the session's sandbox before then. It is kept until
a different person asks for work or the session's harness changes, and it never changes while one of
the session's vendor agents still has a turn under way. A turn of an agent the lead delegated
to never decides it: it runs where the session is. If that is a person's own sandbox and the port
gives the delegated turn to anyone else, an organization included, the turn does not run and says
the agent is not connected for this session's sandbox: a person's sandbox runs only that person's
turns.

Who paid for each turn is on the session's log. After every `agent.turn.usage`, the session records
`shuttle.turn.billed` on the same thread, with the same usage (`turn`, `input`, `output`, and
`cacheRead`, `cacheWrite`, `reasoning` and `model` when known) and `payer`: `{ kind: 'person', id }`
for a turn on a person's sign-in or key, `{ kind: 'organization', id }` for one on an organization's
key (an `apiKeys` key, a `modelKey`, or the host's `llm` port), and `{ kind: 'none' }` for one on
the deployment's own key or on nothing. A metering projector reads that event alone.

Approval expiry covers the pull request publish gate. A decision after the expiry is refused and the
agent is told the proposal expired. Nothing wakes the session when the time passes; the gate is
settled by the late decision, or by the session moving on.

A host that decides by rule gives the port a `decide`. It is asked once when a gate opens: a pull
request proposal (`publish-pull-request`) or a review an agent asks to submit (`submit-review`).

```ts
const approvals: ApprovalPolicy = {
  expiresAfterMs: () => 60 * 60 * 1000,
  decide: async (gate) => {
    // gate.orgId, gate.ownerId, gate.hostMetadata, gate.approvalId
    if (gate.kind !== 'publish-pull-request') {
      return 'undecided'
    }

    // gate.proposal: title, body, draft, repositories, branch, baseBranch, stack, existingPullRequest
    return gate.hostMetadata.autonomy === 'full' ? 'approve' : 'undecided'
  },
}
```

`approve` and `reject` settle the gate at once, as a person's answer would: an approved proposal is
published as it was proposed and an approved review is submitted as it was drafted, and the agent
behind a rejected one is told the host's policy rejected it. The session is never `blocked` on a
gate decided this way. The run records the decision as an `approval.decided` event from
`{ type: 'external', actorId: 'host-policy' }` (`POLICY_DECIDER`), which no person has, and a pull
request published on it is authored by the GitHub App, not by a person. `undecided`, a port with no
`decide`, or a `decide` that throws leaves the gate open, with its expiry: the session is `blocked`
until `answerHeadlessQuestion` or a person in the app decides it.

`gate.ownerId` is the person the session belongs to, or null for an organization's.
`gate.hostMetadata` is the `metadata` given to `startHeadlessSession`, and empty for a session the
host did not start. For a proposal, `repositories` is every repository publishing would push to,
each as `{ id, label, origin }` (`origin` the `RepoRef`'s `origin.kind`: a `github` one gets pull
requests, a `store` one branches);
`branch`, `baseBranch` and `stack` say which layer of the session's stack it is, and
`existingPullRequest` is set when publishing would update a pull request instead of opening one.
For a review, the proposal has the pull request's `repository` and `number`, the `verdict`, the
`summary` and the `commentCount`.

`decide` runs inside the effect that opens the gate, and its answer is recorded with the gate, so a
replayed run does not ask again. It is asked only in a session whose sandbox was bound by a version
that has this port; a gate in an older session waits for a person, as before.

## Headless sessions

```ts
import {
  answerHeadlessQuestion,
  headlessOutcome,
  headlessProgress,
  sendHeadlessMessage,
  setHeadlessPlan,
  startHeadlessSession,
  stopHeadlessSession,
} from '@shuttle/engine'

const { runId } = await startHeadlessSession(host, {
  acting: { kind: 'organization', orgId, service: 'build-host' },
  brief: 'Fix the flaky checkout test',
  repositories: [repo],
  baseShas: { repo_1: headSha }, // optional: start this repository at exactly this commit
  environment: {
    scope: 'team-1', // handed to the environment port as it is
    setup: [{ repo: 'repo_1', command: 'bun install' }],
    env: ['NPM_TOKEN'], // names only: the environment port gives the values
  },
  changeBranches: { prefix: 'changes/wi-7' }, // optional: how published branches are named
  plan: [
    // optional: the steps the host lays out, which the session's lead moves along
    { id: 'fix', title: 'Fix the test', status: 'pending' },
    { id: 'ship', title: 'Open a pull request', status: 'pending' },
  ],
  metadata: { workItem: 'WI-7' },
  idempotencyKey: 'wi-7',
})

const outcome = await headlessOutcome(host, runId)
// { state: 'working' }
// { state: 'completed', changes: [{ repo, dir, branch, baseSha, headSha, review, stack, layer }] }
// { state: 'blocked', question: { approvalId, title, description, kind, expiresAt }, changes }
// { state: 'failed', error, changes }

await answerHeadlessQuestion(
  host,
  runId,
  outcome.question.approvalId,
  { text: 'Use Postgres' },
  acting,
)

await sendHeadlessMessage(host, runId, { text: 'Also fix the cart test' }, acting)
// { messageId }

await stopHeadlessSession(host, runId, acting)
// { stopped: ['thr_…'] }

const progress = await headlessProgress(host, runId)
// { version: 1, activity, question, pullRequests, changes, previews, agents, plan }

await setHeadlessPlan(
  host,
  runId,
  [{ id: 'fix', title: 'Fix the test', status: 'completed' }],
  acting,
)
// { revision, items, source: 'host' }
```

A headless session has no folder (`NO_FOLDER`) and a sandbox of its own, `session:<runId>`.
`harness` picks the agent that works it (`claude-code`, `codex`, …); left out, it runs on the
deployment's default. `team` names the team of agents it runs on, one the host offers (see
"Agents and teams"); left out, it runs on the host's default team. A vendor harness runs on the credential the `credentials` port names, so a
host paying with an organization's own API key picks the vendor that key is for. A
person's session is private to them; an organization's is open to the organization. `metadata` is a
string map Shuttle carries on the session (`hostMetadata` in the session input) and never reads.
`initialPolicy` sets the agents' permissions before the first turn, as "Plan first" does for a
person: `harness: 'shuttle'` with `initialPolicy: { mode: 'plan', workerTurns: 5 }` starts a
session that plans and changes nothing. `plan` and `review` are refused with
`HeadlessRequestError` on any harness but `shuttle`, which is the only one the engine can hold
to them. See "Agent permissions" in [sessions.md](./sessions.md).
`repositories` is 1 to 20 `RepoRef`s. `baseShas` names, per repository id, the 40-character commit to
start from: the checkout (or the memory workspace's snapshot) is made at exactly that commit even
when the branch has moved past it, and the session fails when it starts if it cannot be read. A key
that is not a repository of the request, or a value that is not a full commit sha, is refused with
`HeadlessRequestError`.

`changes` is every layer the session has published: its repository's `id` and `dir`, its `branch`,
the commit it was made on (`baseSha`: the session's base for a first layer, the layer below's head
otherwise), its `headSha`, its `review` (`{ kind: 'pull_request', number, url, draft }` on GitHub,
`{ kind: 'branch' }` in a store), and where it sits (`stack`, null for a repository's first stack,
and `layer`).

`environment` gives the session a setup command per repository and the names of environment
variables. Each setup runs once per sandbox for the run, with `sh -c` in the repository's worktree,
after the sandbox is prepared and with a ten-minute limit; the session records a
`shuttle.setup.ran` event (`{ repo, status: 'ok' | 'failed' | 'skipped', exitCode, note }`, the note
being the command's last line of output with every value hidden). A failed setup does not stop the
session. The memory workspace runs no commands, so its setups are `skipped`. The values of
`environment.env` are asked of the host's `environment` port (`values({ runId, scope, names })`)
each time a setup, a command of Shuttle's own agent or a vendor agent's turn starts, and handed to
that process as its environment, beside a vendor credential's keys (which win on a clash). They are
never put on a command line, in the session's state, in an event or in a log; a name the port does
not answer is left unset. At most one setup per repository, `repo` naming a repository of the
request; names are environment variable names, at most 50. A request that breaks these, or whose
`changeBranches.prefix` could not begin a branch name, is refused with `HeadlessRequestError`.

A session is `blocked` while it has a question open, whatever else is running. `question.kind` says
how to answer: a `question` (an agent's `ask_user`) takes `{ text }`, or `null` for the agent's own
judgment; a `publish-pull-request` proposal, or a `submit-review` (a pull request review an agent
has drafted), takes `{ decision: 'approve' | 'reject' }`. `expiresAt` is when the host's approval
policy stops accepting a decision on a proposal. An answer of the wrong shape for the question, or
for one the session does not have open, is refused with `HeadlessRequestError` and decides nothing.
The decision is recorded as made by whoever `acting` is. `question.approvalId` is null in the rare
case that the run is waiting on a person and does not say for which approval.

`sendHeadlessMessage` sends a session a message, as a person typing into it does: more work for a
`completed` session, or a correction to one that is working. It is recorded as from whoever `acting`
is and answers once it is recorded, not when the session has acted on it. `messageId` names the
message, so sending it again adds nothing; left out, one is made and returned. `kind` says what the
message is when the host already knows (`task`, `correction`, `stop`, …); left out, the session
works it out. A question the session is blocked on is answered with `answerHeadlessQuestion`, not
with a message.

`stopHeadlessSession` stops the turn each of the session's agents is in, as the stop button does:
what they were doing is abandoned and the session stays open for the next message. It answers with
the agent threads it stopped, which is none when they had all finished. A fourth argument names one
agent thread to stop only that one.

`plan` gives the session its steps before it starts: each has an `id` the host chose (letters,
digits, `.`, `_` and `-`, at most 64), a `title` and a `status`, with at most 50 steps. The
session's lead is told those steps and their ids in what it starts with, and to keep the plan
current with its `update_plan` tool, which takes the whole list each time. It can add steps of
its own and change a step's status and detail, but a step the host listed cannot be removed or
renamed by an agent: one it leaves out is put back where it was. Every answer to `update_plan` is
the plan as it was recorded, the host's steps among them, so the lead always has the ids to write
to. The limit of 50 is on the plan a write leaves, not only on the list written: a write that
would pass it once the host's steps are put back is refused, the agent is told why, and
`shuttle.plan.refused` (`by`, `reason`) is recorded in place of an update.
Every write that is made is recorded as `shuttle.plan.updated` with the whole list, who wrote it
(`source: 'host' | 'agent'`, `by`) and a `revision` that goes up by one, so the latest revision is
the plan. `setHeadlessPlan` replaces the plan with the host's list once the session has started (a
step of an agent's that the host leaves out is gone), and is refused with `HeadlessRequestError`
for a plan that breaks a rule or a session that has not started yet, whose plan belongs on its
start request. When the steps differ from the ones the lead was last told, the lead is sent them
as a message that opens `[Plan from the host]`, which starts its next turn: a session that was
idle works again for as long as the lead takes to take the new steps in. A lead on a vendor
harness is told the same way and writes the plan through the same tool, recorded while its turn
runs, not when it ends. Only the agent that leads the session and holds `update_plan` writes the
plan: an agent answering a question beside the work, or one handed a task, is not given the tool
on any harness.

`headlessProgress` reads where the session stands as one typed snapshot, the same one the host's
`progress` is called with (see "Following a session's progress"): beside what `headlessOutcome`
says, it has the plan, the agents, and the pages the agents opened with `open_preview`
(`shuttle.preview.opened`: a sandbox port or an HTML file in the worktree, checked to be there
before it is recorded). Like `headlessOutcome` it takes no `acting`.

`answerHeadlessQuestion`, `sendHeadlessMessage`, `setHeadlessPlan` and `stopHeadlessSession` refuse
an `acting` that could not open the session: another organization, or anyone but the owner and the people it is
shared with for a person's private session. `headlessOutcome` takes no `acting` and answers for any run id, so a host that serves it
to callers checks first that the session is the caller's to read.

`refreshHeadlessDefaultBranches(host, runId, acting)` fetches each linked repository's default
branch into the session's sandbox, as `origin/<branch>`. Agents hold no credential, so they cannot
`git fetch` themselves: a host that lands something on the default branch while a session is open
calls this, then sends the message that says to `git merge` it. Nothing of the session's moves, so
it is safe while an agent works. What the session merges is not counted among its own changes. It
answers `refreshed` and `failed` per repository, and refuses the same `acting` the others do.

`headlessSessions(host)` gives the same calls bound to a host (`start`, `outcome`, `answer`,
`message`, `stop`, `progress`, `setPlan`, `refreshSkills`, `refreshDefaultBranches`), for whatever launches its sessions.

The headless API calls `env.LOOMS_RUN`, so it runs in the host's Worker or anywhere that holds that
binding. `serviceIdentity` is there for a host that puts these calls behind HTTP for a caller
elsewhere; Shuttle's own Worker serves no such route.
