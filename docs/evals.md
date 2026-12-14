# Evals: which team of agents does better

A host declares the teams a session can run on (see "Agents and teams" in `docs/hosting.md`).
Which one should be the default is a question for evidence. The eval harness gives the same coding
tasks to two or more teams on a running deployment and prints a table that says which did better.

```bash
# What it would do. Starts nothing.
bun run --cwd packages/engine eval --dry-run

# Against a local stack: 7 tasks, 2 teams, once each = 14 sessions.
SHUTTLE_EVAL_EMAIL=you@example.com SHUTTLE_EVAL_PASSWORD=... \
  bun run --cwd packages/engine eval \
    --url http://127.0.0.1:5180 \
    --teams conducted,solo \
    --model <model id> \
    --max-sessions 14
```

Every session it starts is a real one, on real models, in a real sandbox. Nothing starts without
`--max-sessions`, and a plan that needs more sessions than that is refused whole, before the
deployment is signed in to.

## Flags

| Flag             |                                                                               |
| ---------------- | ----------------------------------------------------------------------------- |
| `--url`          | Where the web app is served. Or `SHUTTLE_EVAL_URL`.                           |
| `--teams`        | Team names, comma separated. Default `conducted,solo`.                        |
| `--tasks`        | A task set: a directory of tasks, or one task. Default: the tasks that ship.  |
| `--task`         | Run only this task of the set. Repeatable.                                    |
| `--repeat`       | How many times each team gets each task. Default 1.                           |
| `--max-sessions` | The most sessions that may start. Required to start any.                      |
| `--model`        | The model every judged turn runs on. Required: see "What the API lacks".      |
| `--folder`       | The folder sessions start in, by name or id. Default: one with no repository. |
| `--concurrency`  | Sessions at once. Default 2.                                                  |
| `--out`          | Write every run's record to this file as JSON.                                |
| `--dry-run`      | Print the plan and stop.                                                      |

Who is asking comes from the environment, never a flag: `SHUTTLE_EVAL_COOKIE` (a signed-in
browser's cookie header), `SHUTTLE_EVAL_AUTHORIZATION` (an `Authorization` header, for a host
that takes one), or `SHUTTLE_EVAL_EMAIL` with `SHUTTLE_EVAL_PASSWORD`, which signs in at
`/api/auth/sign-in/email`. Use an account made for the purpose: its sessions fill its workspace.

`--url` is the origin a browser opens, not a Worker behind it: the sign-in only trusts requests
from the web app's origin. Locally that is the dev server, which passes the API through.

The deployment needs a sandbox that runs commands (any `SHUTTLE_WORKSPACE_MODE` but `memory`),
the teams named, and a folder with no repository linked (or `--folder`).

## How a session is driven

Over the deployment's HTTP API, the one its web app uses: `POST /workspace/sessions` with the
team, `POST /sessions/{id}/say`, the run's state and log under `/runs/{id}`, the sandbox's file
routes, and the terminal a person opens for commands. No route was added for evals, so a team is
measured on the path a person's session takes: the same routing, sandbox, model gateway and
limits. `startHeadlessSession` was the other candidate. It needs a host's Durable Object bindings
and a linked repository, and Shuttle's own Worker does not serve it, so it would measure a
different path and could not run against a deployment at all.

The harness only talks to a `Deployment` (`packages/engine/scripts/eval/deployment.ts`). A host
that embeds the engine can supply its own, over its own API or `startHeadlessSession`, and call
`runPlan` and `report` from its own script.

One run goes like this:

1. A session is started on the team. The harness reads the team back from the run and marks the
   run invalid if the deployment started another.
2. A task that brings files cannot have them in place before the first turn (see below), so its
   session is started on a fixed message asking it to run `pwd` and wait. Once it is quiet the
   harness checks that the session's worktree is there, and asks once more if it is not: a lead
   may hand the command to an agent with no shell. A session that still has no worktree is an
   invalid run. Then the model is set, the files are written and committed, and the task's goal
   is the next message. Every team gets the same messages, and nothing before the goal is
   measured. A task with
   no files, or one that names a `folder`, starts on its goal.
3. Later messages are sent when their delay is up, or as soon as the session goes quiet if that
   is sooner. A question the session asks is answered with the task's `whenAsked`, or left to the
   agent's judgment. A pull request or review it proposes is never approved.
4. The session is done when it has stayed quiet for a few seconds, or at the task's time limit,
   when it is stopped.
5. The checks are judged: first what the repository and the log say, then the task's hidden
   files are written and its commands run.

## Reading the table

```text
solo passed more: 11/14 (79%) against conducted's 9/14 (64%). With 14 judged runs a team, ...

task                    conducted   solo
fix-failing-test        2/2 (100%)  2/2 (100%)
...
all tasks               9/14 (64%)  11/14 (79%)
invalid runs            0           1

per judged run (median)  conducted  solo
model turns              14         9
input tokens             212k       96k
...
```

A run is **pass** when every check passed and **fail** when one did not, or the time ran out. A
run is **invalid** when it says nothing about the team: a model call failed for good, an agent
thread or the session stopped on an error, the sandbox would not run a command, or the deployment
refused something. Invalid runs are listed apart with their reason and are in neither the passes
nor the totals. Three in a row stop the eval. Every failed and invalid run is listed with its
session id, so it can be opened and read.

Seven tasks once each is a smoke test. A difference of a run or two is noise; use `--repeat`.

## Tasks

A task is data. A task set is a directory holding tasks, each either a directory:

```text
my-tasks/
  parse-dates/
    task.json
    files/            the repository the task starts from
      src/dates.js
    hidden/           written after the session is quiet, before the commands run
      checks/dates.test.js
```

or a single `parse-dates.json` with `files` and `hidden` written inside it, path to text.

```json
{
  "goal": "The date parser rejects 2024-02-29. Fix it.",
  "timeLimitMinutes": 10,
  "messages": [{ "afterSeconds": 30, "text": "Keep the public function names as they are." }],
  "whenAsked": "Follow ISO 8601.",
  "checks": [
    { "run": "node --test checks/*.test.js", "name": "the hidden tests pass" },
    { "exists": "src/dates.js" },
    { "changed": "src/dates.js" },
    { "unchanged": "test/dates.test.js" },
    { "reply": "leap year" },
    { "pullRequest": false }
  ]
}
```

Checks are about the outcome only. `run` is a shell command in the repository that must exit 0.
`exists`, `changed` and `unchanged` name a file; `untouched: true` means no file changed at all.
`reply` is a pattern that what the session said to the person must match. `pullRequest` is
whether one was proposed. There is no check on how the work was done.

To run a task against a real repository, link it to a folder on the deployment and give the task
`"folder": "<name>"` instead of `files`. The session starts on the goal in that folder.

The tasks that ship (`packages/engine/scripts/eval/tasks`) need only Node in the sandbox: a bug
with a failing test, a feature judged by a hidden test, a refactor that must stay green, a
question that needs no edit, a correction sent mid-session, an instruction that could mean two
things, and a file written from nothing.

## What the API lacks

The harness works around three gaps. Each makes it weaker than it should be.

- **No way to give a session its files, or a setup command, when it is created.** Hence the held
  start in step 2: one extra turn per run, and a team whose lead handles "wait" badly is judged
  on a session that began oddly.
- **No route runs a command in a session's sandbox.** Checks go through the terminal WebSocket
  with the exit code read from a marker in the output. A deployment in `memory` mode has no
  terminal, so no check that runs a command can be judged there.
- **No route lists the models with what they cost, and a session cannot be created on a model.**
  The harness cannot pick the cheapest, so `--model` is required. It is set right after the
  session is created; a task that starts on its goal can run its first turn on the default.
