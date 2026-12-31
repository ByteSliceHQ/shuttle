# Sandboxes: providers, local machines, and moving between them

A session works in a sandbox. Where that sandbox runs is a provider's business, and a session can
move between sandboxes, and so between providers, with its work intact.

## The layers

```text
session (LoomsRun DO)          decides which sandbox a turn runs in, and moves the work
  └─ SessionSandbox DO          one per sandbox; the same class for every provider
       └─ SandboxProvider       memory | cloudflare | daytona | archil | local
            └─ SandboxHost      exec + files: all a workspace, agent run or stack op needs
```

- `packages/sandbox/src/providers/` holds one file per provider and `registry.ts`. Nothing
  outside that folder names a provider. Adding one is a file there and a line in the registry.
- A sandbox's **name** says where it runs. `local:<org>:<user>:<device>` is a person's own
  machine; every other name runs on the deployment's provider (`SHUTTLE_WORKSPACE_MODE`).
- `session/handoff.ts` moves a session whenever the sandbox it should run in is not the one that
  holds its files. The work travels through the deployment's git store as git refs: the session's
  branches plus a snapshot commit of the uncommitted and untracked files, under the refs the store
  names for the session. Ignored files are rebuilt on arrival. Any smart-HTTP git remote can be the
  store, or Code Storage; see "Git stores" in `docs/hosting.md`.
- Repositories are checked out with `checkoutRepos` (`packages/sandbox/src/checkout.ts`), which a
  host can also use for machines of its own. Every git command that carries a credential gets it
  through its environment (`GIT_CONFIG_*` holding an `http.<origin>/.extraHeader`), never on its
  command line, in a URL or in `.git/config`, so a sandbox's process list never shows a token.

## Providers

| Provider     | Selected by                    | Machine                                    | A person's own | Disk when stopped              | Idle stop                          | Output              | Previews                           |
| ------------ | ------------------------------ | ------------------------------------------ | -------------- | ------------------------------ | ---------------------------------- | ------------------- | ---------------------------------- |
| `memory`     | `SHUTTLE_WORKSPACE_MODE` unset | none: files in the Durable Object          | no             | kept in Durable Object storage | n/a                                | n/a                 | none                               |
| `cloudflare` | `container` (or `cloudflare`)  | the Durable Object's own container         | no             | gone; work is rebuilt from git | the container's inactivity timeout | whole, at the end   | the container's ports, in process  |
| `daytona`    | `daytona`                      | a Daytona sandbox                          | yes            | kept, sign-ins included        | Daytona's auto-stop, 30 minutes    | whole, at the end   | Daytona preview links with a token |
| `archil`     | `archil`                       | a Firecracker microVM on Archil            | yes            | kept, sign-ins included        | Shuttle's own alarm, 30 minutes    | streamed as printed | private port tokens, never public  |
| `local`      | the sandbox's name (`local:…`) | a person's own machine, through the runner | yes            | kept on the machine            | stopped when the runner stops      | whole, at the end   | one `exec` per request             |

`SandboxHost.exec` takes `onOutput`, which every provider calls: Archil with each piece of output
as the command prints it, the others once per stream when the command ends.

Stopping a command works the same on every provider, and asks nothing of a host but `exec`. A
workspace runs each command under `timeout`, which leads a process group, and the command's shell
notes that group's id in `/tmp/.shuttle-exec-<id>` for as long as it runs. `kill(execId)` runs a
second command that signals the group. It answers whether there was anything to stop, and fails
when a running command could not be stopped. One whose machine is still starting is never sent. A
stopped turn waits ten seconds at most for that answer, and says the command may still be running
when none came.

A provider may end whatever a command left in its process group once the command returns; Archil
does. Anything meant to outlive its command is therefore started in a process group of its own
before the command moves on (bash's `set -m`; `setsid` alone races that end). Agent runs are
started that way, and stopping one signals its bridge and, 10 seconds later, kills whatever is
still in its group, the vendor's command line included. The agents are told to keep a server
running with `(set -m; nohup <command> > /tmp/<name>.log 2>&1 < /dev/null &)` for the same reason. One
started with a plain `nohup <command> &` stays in the bridge's group and is killed with it when
the run is stopped.

## Archil

`SHUTTLE_WORKSPACE_MODE=archil` runs the deployment's sandboxes on
[Archil](https://docs.archil.com/compute/sandboxes/introduction): each is a Firecracker microVM
whose root disk (the image plus a copy-on-write layer) survives a stop and a start. The host
passes:

| Setting             | What it is                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `ARCHIL_API_KEY`    | The API key. A secret.                                                                    |
| `ARCHIL_REGION`     | `aws-us-east-1`, `aws-us-west-2` or `aws-eu-west-1`, the regions with sandboxes.          |
| `ARCHIL_IMAGE`      | The image, by digest: `name@sha256:<digest>` or the id of an image built in Archil.       |
| `ARCHIL_VCPUS`      | Optional; vCPUs for a person's sandbox. Default 2.                                        |
| `ARCHIL_MEMORY_MIB` | Optional; memory for a person's sandbox in MiB. Default 4096.                             |
| `ARCHIL_API_URL`    | Optional; the control plane's address in place of the region's.                           |
| `ARCHIL_SANDBOXES`  | Optional; the host's machine for sandboxes that are not a person's (below). Not a string. |

`SHUTTLE_PERSONAL_SANDBOXES=off` is for a host that runs every sandbox on its own key and keeps no
person's sign-in anywhere. On Daytona and Archil a session then stays in the sandbox it was bound
to (`session:<runId>` for one a host started), whoever gives it work, and the Archil provider
refuses to make a person's sandbox at all.

The image is built from `packages/sandbox/Dockerfile`, pushed to a registry Archil can pull from,
and named by its digest (Archil images are amd64 only). Sessions that run the unattended preview
browser (`browse_preview`) layer `packages/sandbox/Dockerfile.browser` on top of the base image so
ordinary coding sandboxes stay slim; select that image per sandbox via `ARCHIL_SANDBOXES` on
Archil or `MICROSANDBOX_SANDBOXES` on local `microsandbox` (which forwards `x-microsandbox-image`,
`x-microsandbox-vcpus`, `x-microsandbox-memory-mib` and `x-microsandbox-labels` headers to the
local daemon).

A sandbox keeps the image it was made from for as long as it exists, so one kept across releases
would keep an older release's agent bridge and miss its tools. Each
time the sandbox object finds its machine running, before the first command, it compares the
digest in `/opt/shuttle-bridge/.shuttle-bridge-digest` with the bridge `@swirls/shuttle` was built
with and, when they differ, writes that bridge's entrypoints (`main.ts`, `lsp/cli.ts`,
`lsp/daemon.ts`, `browser/cli.ts`, each one self-contained) over the image's. The bridge follows the Shuttle
release; the vendors' tools follow the image, which a person's sandbox is moved to (below). A failure is logged and tried again before the next
command.

**A person's sandbox** (`user:<org>:<user>`) is one per person per organization, named
deterministically (`shuttle-user-<org>-<user>`, shortened with a hash past Archil's 63
characters) and found by its labels before anything is created. What it keeps and what it never
does:

- Its root disk keeps whatever the person signed in to. Shuttle checks the sign-in with `test -s`
  and nothing else: its host refuses to read the vendors' sign-in directories, and the sandbox
  object refuses `collectAgentFiles`. `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are set to
  `/root/.claude` and `/root/.codex` on the machine and on every command, so they stay on the
  root disk. Each time the sandbox is found running, before its first command, the sandbox object
  makes whichever of them is missing, readable only by root: Codex will not start while
  `CODEX_HOME` names a directory that is not there.
- No disk is mounted at, over or inside `/root`, `/home` or a vendor's config directory; the
  client refuses such a mount for any sandbox.
- Its egress policy is `{ default: "allow" }` with no rule at all: no transform, forward or drain
  rule, so Archil has no reason to decrypt the vendors' sign-in and API traffic.
- It is stopped after 30 minutes without a command, a terminal or a preview, by the sandbox
  object's own alarm. Archil's idle timeout is turned off (`idle_ttl_seconds: 0`) because it
  pauses, and a pause keeps a copy of memory. A stopped sandbox is started cold on next use,
  which also discards any memory snapshot.
- The client has no fork, pause, resume, public-port or network-policy call, and reads no disk
  checkpoint back; a test holds it to that.
- When its person disconnects an agent and no other agent is signed in there, it is stopped, unless
  something is at work in it. It keeps its disk, which holds the work of the person's sessions.
- `DELETE /workspace/machine` deletes it with its disk and its sign-ins, and reads it back as gone.
  It first lists the sessions that have files on the disk and has each save its work to the git
  store: the branches named after it, the branch it has checked out, and the files that are not
  committed. If one of them is working, could not save, or did anything while the rest were saved,
  the machine is kept and the answer names it. So it is when a session has a repository inside its
  own, a merge or rebase that is not finished, or anything beside its repositories.
- Then every repository on the disk is looked at once, and the machine is kept when one has
  something no save holds: a stash, a commit, a tag on a commit made there, or changes in a worktree
  an agent made. Whatever a branch or a checkout still leads to counts, and so does what only git's
  reflog leads to, such as after `git reset` or once a branch was deleted. Two things do not: a
  commit that an amend or a finished rebase replaced and nothing else leads to, and the branches of
  a session that moved to another machine, as it left them. The answer names the repository and what
  kind of thing it is, never a branch or a path, and has the ids of the commits and stashes in
  `commits`.
- To save those commits, put each on a branch whose name starts with that of the session's own branch:
  every save holds those. That is `shuttle/` and the last two folders of the worktree's path, whichever
  branch is checked out. Do it in a session on that repository **that only you can open**, since
  whoever can open the session can read what is put there. Sharing that session later shares everything
  put in it. Name the commits the answer has and no others: the sessions on a machine share one clone,
  and other sessions' work is in it too. In the session's worktree, with the ids from the answer:

  ```sh
  own=shuttle/$(git rev-parse --show-toplevel | awk -F / '{ print $(NF - 1) "/" $NF }')
  for commit in 1a2b3c4d 5e6f7a8b; do
    git branch "$own-kept-$(git rev-parse --short "$commit")" "$commit"
  done
  ```

  Then drop a stash that was among them. An answer names at most 20 commits for a repository, and the
  next one the rest. Nothing has to be taken out of the reflog.

- A tag has to be removed too, by the session that made it, once its commit is on such a branch, or
  the file it is on is committed. Changes in another worktree have to be committed there; the next
  answer then has those commits.
- A save holds the branch that is checked out with its history, whoever made it. A session
  others can open that checks out a branch of a private session on the same machine gives them its
  commits.
- It is kept too while an agent, a command or a terminal is at work in it, while a session is still
  saving its work after it stopped, and when it was used after its sessions were looked at.
  `GET /workspace/machine` says whether there is one to delete, without making or starting it. The
  button is `Shuttle.CloudMachine`, on the Connections page in Shuttle's own app.
- What git ignores, such as `.env`, dependencies and build output, is not saved and goes with the
  disk. So do untracked files and folders with the names of those (`NEVER_WORK` in
  `workspace-summary.ts`, such as `dist` and `.vercel`), also where the repository does not ignore
  them. So does everything outside the sessions' repositories, such as files in the home directory,
  and with the repositories: commits you amended, or that a rebase replaced or dropped, a tag on a commit that came from
  the repository's remote, the commits of a submodule that was since removed, and checkpoints.
- A session whose machine was deleted, or lost by its provider, gets its last save back the next
  time it is given work, before its agent runs. When the branch it was on is not named after it and
  another session has moved that branch on since, the saved one comes back as
  `shuttle/<run>-saved/<name>`. A worktree the save was not restored to is never saved over it: the save fails
  instead and says so.

**When the deployment's image changes**, a person's sandbox is replaced (`archil-personal.ts`).
Archil has no call that changes a sandbox's image or puts its root disk under another one, so a new
sandbox is made from the current image and the person's files are carried over to it:

- The image is recorded in the label `shuttle.image`. A sandbox with another value, or none, is
  replaced the next time it is used after it went down (stopped, exited, or paused by Archil at the
  session limit), when it would be started cold and nothing is running in it. One found running may
  have a session working in it and is kept until it has stopped.
- `/root` and `/workspace` are carried: sign-ins, settings, repositories, worktrees and agent runs.
  Where the new image has a file of the same name, the newer of the two is kept, so its newer tools
  stay and so do the person's edits; in the vendors' sign-in directories the person's own is always
  kept. Anything installed or changed elsewhere (`apt` packages, `npm -g`, `/tmp`) is not carried,
  and a repository's setup command runs again.
- The files never pass through Shuttle. The old sandbox serves them once, as a `tar` stream, on a
  port that only a ten-minute port token opens, and the new one fetches them from there
  (`bridge/carry.ts`). Shuttle hands the new one the token and is told how many bytes went across
  and their SHA-256.
- The old sandbox is deleted only when both ends report the same bytes and digest and they are on
  the new one's disk. Until then it is the person's: the new one's label `shuttle.replaces` names
  it, and a sandbox whose `shuttle.replaces` still exists is never used and is deleted when it is
  next seen. So a replacement that fails or is cut short leaves the person with the sandbox they
  had. One that failed is not tried again with the same image for a day.
- The new sandbox's name ends with the start of the image's digest, because Archil's names are
  unique and cannot be changed. A host that looks a person's sandbox up itself lists by
  `personalSandboxLabels(name)` and picks with `currentPersonalSandbox`, never by name.

The first use after the image changed waits for this. Measured on 2026-12-29: 400 MB in 10,000 files
went across in 1.5 seconds, and making a sandbox took one to two. It is given up after five minutes.

Previews reach a port through a port token the sandbox object mints and keeps (`X-Archil-Token`),
behind Shuttle's own preview host; the port is never exposed publicly and the token never
reaches the browser. The terminal is a process with a terminal over Archil's process protocol.

**A sandbox a host runs on its own key** (any other name) gets the machine the host's
`ARCHIL_SANDBOXES.sandboxFor(name)` returns: image, vCPUs, memory, an egress policy (required;
there is no default), labels, mounts, and time limits with what happens when they run out. Size
applies when the sandbox is created; Archil keeps it for the sandbox's life. With no
`ARCHIL_SANDBOXES`, such a sandbox is refused by name. The host may also name the machine
(`name`, kept for the sandbox's life, since it is found by it) and say how long it may stay unused
before the sandbox object stops it, keeping its disk (`idleStopSeconds`, 30 minutes when left
out). Where a host's label has the same key as one Shuttle adds (`app`, `kind`,
`shuttle.sandbox`), the host's is kept.

**The client** (`archil-client.ts`, `archil-process.ts`) is Shuttle's own and runs in a Worker or
Durable Object: `fetch` for the control plane, and the standard outbound WebSocket for
`archil.connect.v2`, with the connection token as a subprotocol and protobuf frames from
`@archildata/api-types/process`. Archil's own `disk` package was tried first: in workerd its
default build sees `process.versions.node` and loads `undici` for every control-plane request,
and the first call fails with `No such module "undici"`. Shuttle's client was run in workerd
(`wrangler dev`) against a local stand-in for Archil: a control-plane call, a process connection
with the token as a subprotocol, a command's streamed output and its exit.

Every call has a time limit (`archil-deadline.ts`) and fails with `ArchilTimeoutError` when Archil
does not answer in it. A read is tried again; so is following a running command. Anything else is
not, since it may have been carried out: a sandbox whose making was never confirmed is looked for
by name. A process connection that leaves a start, an attach, a kill or a resize unanswered is
dropped, and other commands on it are followed again on a new one. Three waits have no limit of
their own: a preview request, which a person's own server answers; a command's exit, which is as
long as the command's own limit; and the host's own reads and writes of a file, which end when
something else sent on their connection is not answered.

Tests run against an in-memory Archil (`testing/archil-fake.ts`) built from Archil's API spec and
its SDK's protocol scenarios. `archil.live.test.ts` runs against the real service when
`ARCHIL_API_KEY` is set, and is skipped by name otherwise.

**Not proven yet, without an Archil account:**

- How long a sandbox takes to start, from nothing or from stopped. Archil publishes no figure.
- Archil's documentation disagrees with itself on TLS: its firewall guide says plain allow rules
  never decrypt, while its API spec says port 443 is terminated when domain rules are present.
  A person's policy has no rules at all, which should keep it out of both readings; that has not
  been checked with a certificate seen from inside a sandbox.
- How long Archil keeps a stopped sandbox, and what its disk costs while stopped. Whether a
  deleted sandbox's earlier stop checkpoints are purged, and when.
- A sandbox kept busy for 24 hours is paused by Archil (the session limit), which Shuttle cannot
  turn off.
- Port tokens serve HTTP/1.1 only, so previews have no WebSockets (no hot reload).
- Whether Archil's own error pages for a port with nothing listening can be told apart from an
  app's own; they are passed through as they come.
- The process protocol from inside a Durable Object rather than a Worker, and against Archil's
  real runtime: flow control, a drain, and a reconnect after a sandbox moves host.

## Local sandboxes

The desktop app (`apps/desktop`, Electron) starts a runner (`apps/runner`) beside its window. The
runner keeps a sandbox on the machine and dials **out** to its `SessionSandbox` Durable Object
over one WebSocket (`packages/runner-protocol`). Requests come down the socket; nothing listens
on the machine, so it works the same against `wrangler dev` and a deployed Worker.

The runner picks a backend by what the machine has (`apps/runner/src/detect.ts`):

| Backend               | Isolation                                      | Status                    |
| --------------------- | ---------------------------------------------- | ------------------------- |
| `microsandbox`        | one microVM per sandbox                        | works (Apple Silicon Mac) |
| `docker`              | Linux VM on macOS/Windows; namespaces on Linux | works                     |
| `podman`              | same                                           | same code, untested       |
| Apple `container`     | one microVM per sandbox (macOS 26, arm64)      | not written yet           |
| Seatbelt / bubblewrap | OS policy on a host process                    | not written yet           |

They are tried in that order. `SHUTTLE_LOCAL_BACKEND` names one to use instead.

**The built-in sandbox** ([microsandbox](https://github.com/superradcompany/microsandbox)) is
the one that needs nothing installed. Its runtime is two files, `msb` and `libkrunfw`, which the
packaged app carries and the repository gets as an optional dependency of `apps/runner`. Each
sandbox is a Linux guest with its own kernel, started as a child process on the Mac's
hypervisor. The runtime keeps its images, disks and volumes in `~/.shuttle/msb`
(`SHUTTLE_MSB_HOME`; the path has to be short, because Unix sockets live under it). The sandbox
is stopped when the runner stops and started again when it is next needed, which takes a
fraction of a second.

It does not use the cloud image. That image holds the vendors' agent command lines, and of
those only Codex's licence allows redistribution, so Shuttle cannot hand it to people. The
built-in sandbox starts from the public `node:24-bookworm-slim` image instead and, the first
time it comes up, installs the same tools from the vendors and copies in the agent bridge
(`apps/runner/src/provision.ts`; about half a minute on a good connection). They stay on its
disk. A change to the tool versions or the bridge is applied the next time the runner starts.
The versions are kept equal to the `ARG`s in `apps/worker/Dockerfile` by a test.

A container backend runs the same image as the cloud sandboxes, with the session's files at
`/workspace`, in volumes the engine keeps. Nothing from the host is mounted. Either way the
session sees the same Linux and the same `/workspace`, and that sameness is what makes a move
invisible to it. A process backend (Seatbelt, bubblewrap) cannot give
a process a `/workspace` of its own on macOS, so it needs the workspace root to stop being a
constant first.

## Where a session runs

- A session started in the desktop app starts on that machine when its sandbox is up. The app's
  Sandbox menu turns that off.
- The pill in the session's title bar moves it: `POST /sessions/:id/sandbox/place` with
  `{ "to": "cloud" }` or `{ "to": "local", "deviceId": "…" }`. Asked for while a command is
  running in the sandbox, the move waits and happens when the session stops working.
- A move made from the pill is recorded in the session as `shuttle.sandbox.moved`.
- A machine only runs its owner's turns. When someone else gives the session work, that turn
  runs in the cloud and the work follows.
- Work is saved to the git store every time a session stops working. The save is an effect of the
  session (`shuttle.saveWork`): it is tried up to five times over a few minutes, and the session's log
  says what came of it, `shuttle.work.saved` or `shuttle.work.save_failed`. The session shows the
  second. A move that was waiting is made after the save, and `shuttle.sandbox.move_failed` says when
  it could not be. A session can therefore leave a machine that is closed or offline: the cloud sandbox is rebuilt from the last save.
  Whatever changed on the machine after that save stays there, and the pill says so.
- In Shuttle's own app the saves of a linked GitHub repository are in the organization's copy of
  it in Code Storage. That copy is deleted, saves included, as soon as no folder of the
  organization links the repository: when it is unlinked from its last folder, when its GitHub
  account is disconnected, when the GitHub App is uninstalled, and when the repository is taken
  out of what the App may access. A session still running keeps the files in its sandbox, but
  can no longer save them or move. Because it deletes what everyone's sessions saved, unlinking
  a repository from its last folder is for an owner or admin, as disconnecting an account is.

## Machines and their tokens

A runner does not carry a person's sign-in. The desktop app registers the machine
(`POST /runners`, as the signed-in person) and gets a token that can do one thing: connect that
machine's runner as that person in that organization. Only the token's hash is stored
(`shuttle_runner_device`, migration `0005`). The app keeps the token encrypted with the
operating system's keychain. `GET /runners` lists a person's machines; `DELETE /runners/<id>`
forgets one, which ends its token and cuts its runner off.

Vendor agent sign-ins (Claude Code, Codex, Cursor, Antigravity) are per sandbox. In the desktop app the
Connections page has a This machine / Cloud switch; a sign-in made on the machine stays in its
sandbox there.

## Running it

```bash
bun run dev        # worker + web, as before
bun run desktop    # the desktop app, against http://127.0.0.1:5180
```

`SHUTTLE_DESKTOP_URL` points the app at another Shuttle. With the Docker or Podman backend the
first launch builds the sandbox image from `apps/worker/Dockerfile` if the machine does not have
`shuttle-sandbox:dev`.
`SHUTTLE_SANDBOX_CPUS` and `SHUTTLE_SANDBOX_MEMORY_MB` cap what a new sandbox may use. Moving
needs a git store (a host's `STORE`, or Code Storage on `PIERRE_ORG` and `PIERRE_PRIVATE_KEY`) and
a cloud provider with a machine behind it (`container`, `daytona` or `archil`, not `memory`).

The runner on its own: `SHUTTLE_URL=… SHUTTLE_RUNNER_TOKEN=… bun apps/runner/src/main.ts`, or
the single binary from `bun run --cwd apps/runner build`. `--remove` deletes the machine's
sandbox.

## Remaining gaps

As of 2026-11-16. Tested: macOS on Apple Silicon with the built-in sandbox and with Docker
Desktop, against `wrangler dev`, with Daytona as the cloud provider.

### Local backends

- The built-in sandbox depends on microsandbox, which calls itself beta. Its version is pinned
  in `apps/runner/package.json`. It has been run on one Apple Silicon Mac; its Linux (KVM) and
  Windows runtimes are not bundled or tried, and it does not support Intel Macs at all.
- The built-in sandbox's first start downloads the tools from the vendors and Debian. With no
  network, or with one of those sources down, the sandbox does not come up.
- The built-in sandbox's root disk is capped at 32 GB and nothing reports how full it is.
- Apple `container` (one microVM per sandbox) is not written. With the built-in sandbox in
  place it is no longer needed for isolation.
- Podman shares the Docker code path and has never been run.
- No process-level backend (Seatbelt on macOS, bubblewrap on Linux). It is blocked on
  `/workspace` being a constant in about 30 files: a host process on macOS cannot be given a
  `/workspace` of its own, so the workspace root has to become a property of the host first.
- Linux and Windows are untested. Windows will most likely mean running the Linux path in WSL2.
- Sandboxes have open network access. There is no egress allowlist. microsandbox has network
  rules (`--net-rule`, `--net-default-egress`) that the built-in backend does not set yet.
- The Docker and Podman backends need the image built from `apps/worker/Dockerfile`, which a
  machine without this repository can only get from a registry. None is published, on purpose:
  see the licence note above.

### Moving between local and cloud

- Edits left on an offline machine are flagged but not reconciled when it reconnects.
- Only a move made from the pill is recorded as an event. A move that happens on its own (a
  queued move at the end of a turn, or a turn for someone else) is not.
- A queued move has unit tests but was not seen end to end: the session's activity snapshot
  read `idle` throughout a running turn, so the guard that matters is the sandbox's own "a
  command is running" check. That snapshot being wrong is worth its own look; other routes
  rely on it.
- Ignored files (dependencies, build output) are not carried, and nothing reinstalls them on
  arrival. Running dev servers and background processes are not carried either.
- Moving needs a git store. There is no other transport for deployments without one, and a
  `memory` cloud provider cannot take part at all.
- Large moves are untested: big repositories, many repositories, large untracked files.

### Runner and protocol

- Everything is one JSON frame with base64 bytes. Large files and command output are held whole
  in memory on both sides, and are bounded by the WebSocket message limit. There is no streaming.
- Previews are plain HTTP, one request at a time, each through an `exec` into the sandbox: no WebSockets
  (so no hot reload), no streaming responses, and slow for pages with many assets.
- Machines can be listed and removed through the API. There is no page for it yet.
- A machine removed from Shuttle registers itself again the next time its app is launched by
  the same signed-in person.

### Desktop app

- Packaged for Apple Silicon Macs only (see "Packaging the desktop app"), with an ad hoc
  signature unless a Developer ID is given. No notarization has been run, and there is no
  deep link for signing in through the system browser.
- GitHub sign-in happens inside the app window. It should hand off to the system browser and
  come back through a deep link.
- The window loads the UI from a Shuttle deployment. Nothing works offline.
- Electron's install script did not run on the first `bun install`. `electron` is now in
  `trustedDependencies`; a fresh clone has not been tried.

### Verification

- The desktop update flow has automated state tests. Installing a signed Mac update still needs
  release testing. The runner has tests for its link and its lock; the container backend is
  exercised by hand.
- Never run against a deployed Worker, where the runner's socket hibernates for real.
- A vendor agent turn on a local sandbox has not been run: the sign-in switch and listing work,
  but no subscription was signed in there.

## Packaging the desktop app

From `apps/desktop`:

```bash
SHUTTLE_DESKTOP_URL=https://shuttle.example.com \
SHUTTLE_SANDBOX_IMAGE=registry.example.com/shuttle-sandbox:latest \
bun run package
```

This writes `release/Shuttle-<version>-<arch>.dmg`, the update `.zip`, and `latest-mac.yml` for the architecture of the Mac it runs on.
The app holds the compiled runner, the built-in sandbox runtime, the agent bridge, and one small
file, `desktop.config.json`, naming the deployment its window opens and, when given, the image
a Docker or Podman fallback pulls. `SHUTTLE_SANDBOX_IMAGE` is optional. `SHUTTLE_DESKTOP_URL` and
`SHUTTLE_SANDBOX_IMAGE` in the environment still win over that file when the app is started.

No secret goes into the build. Models, GitHub, cloud sandboxes and the git store are used by the
deployment; a person signs in to it in the app's window, and the only credential the app then
keeps is that machine's own token, encrypted with the Keychain.

The app is signed with the hypervisor entitlement (`entitlements.mac.plist`), which the sandbox
runtime needs to start a virtual machine.

Set `CSC_NAME` to a Developer ID Application identity to sign with it; electron-builder then
notarizes when it finds Apple credentials in the environment. Otherwise the signature is ad
hoc: the app runs, but a Mac that downloaded it refuses to open it until its owner chooses
Open Anyway under System Settings, Privacy & Security.

### Desktop updates

Developer ID builds check `https://shuttle.codes/download/latest-mac.yml` shortly after launch and every
four hours. The bottom-left sidebar also offers a manual check. People choose when to download
and when to restart; the app never installs an update on quit automatically. Development builds
do not check for updates.

The release workflow builds a new Apple Silicon version for each push to `main`, then
uploads it to the existing `shuttle-releases` R2 bucket. Builds are ad hoc by default, with a
manual download link in the sidebar and no automatic installation. Once Apple credentials exist,
set `SHUTTLE_SIGN_DESKTOP=true` to enable signed releases and the automatic updater.
The ZIP and DMG are uploaded before the
update manifest, so an available update always points to uploaded binaries. The public feed works
without giving desktop apps credentials for the private source repository. See
[deployment setup](deployments.md) for required GitHub variables and secrets.

For a manual release, package with a stable Developer ID signing identity and notarization
credentials, then upload the generated DMG, ZIP, blockmaps, and `latest-mac.yml` to R2, publishing
the manifest last. Packaging uses `--publish never`; the workflow performs publication. macOS
requires signed apps for automatic installation. An older build without the update bridge or
with the previous GitHub feed needs one manual upgrade first.
