# Agent instructions

## Commits and pull request titles

Pull requests are squash-merged, so a pull request's title becomes its commit on `main`
(GitHub adds the PR number and drops the body). Commit messages and pull request titles follow
[Conventional Commits](https://www.conventionalcommits.org/), checked in CI by commitlint
(`commitlint.config.js`):

```text
<type>(optional-scope)!: <summary>
```

- Use one of these types: `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`,
  `revert`, `style`, or `test`.
- Start the summary with a lowercase word, ideally an imperative verb. Names, acronyms and code
  identifiers keep their own case after that (`HTTP`, `API`, `GitHub`, `basePath`), and a
  camelCase identifier may come first. No trailing period.
- Mark a breaking change with `!` (`feat(engine)!: …`).
- Keep the summary concise. No length is enforced.
- Use `feat` for new user-facing behavior and `fix` for user-facing bug fixes.
- Check a pull request title before opening the PR, and again after renaming it, since CI does
  not re-run on an edit: `printf '%s\n' "<title>" | bun x commitlint`.
- Run `bun run verify` before committing.

## Architecture

Shuttle is a Looms application, not a Looms package.

- `packages/engine` (`@shuttle/engine`) owns the custom Looms modules (`session`, `pulls`, `reflect`, `workspace`) and `shuttleModules(host, …)`; `packages/sandbox` and `packages/git` sit under it. `apps/worker` is a host of them: Cloudflare hosting, auth and the HTTP API. The run's Durable Object is the engine's `ShuttleRun` (`@shuttle/engine/worker`), which a host subclasses. See `docs/hosting.md`.
- `apps/web` is the session UI, assembled from `packages/react`.
- `packages/react` is the UI as parts (`@shuttle/react`), for this app and for other hosts.
- `packages/core` (`@shuttle/core`) holds what the runs say: the workspace and pulls runs'
  event catalogues and schemas, which the Worker registers and the UI reads.
- `apps/desktop` hosts that UI in Electron and starts `apps/runner`, which keeps a sandbox on the machine.
- Sandbox providers live in `packages/sandbox/src/providers`; nothing outside it names one. See `docs/sandboxes.md`.
- Depend on published `@swirls/looms`. Link a local Looms build only when developing SDK changes.

## HTTP API

Every JSON route is declared once, in `packages/api` (`@shuttle/api`), as an
[oRPC](https://orpc.dev) contract: method, path, and zod schemas for input and output.

- **Where routes live:** what any host serves (a session, its sandbox, assets, the terminal, the
  firehose, a run's log, subscription sign-in) is in `packages/engine/src/api`, grouped into the
  `ApiModule`s that `serveShuttle` mounts. What only Shuttle's own app serves (the workspace,
  runners, GitHub, the tenant) is in `apps/worker/src/api`, mounted as one more module.
- **Adding a route:** declare it in `packages/api/src/<domain>.ts` and implement it with
  `api.<domain>.<name>.handler(...)` in whichever of the two it belongs to. Input and output are
  validated against the contract; throw `ORPCError` (or `badRequest`/`forbidden`/`notFound`) for
  failures. Never parse a body by hand or cast it.
- **Not on the contract:** WebSocket upgrades, redirects and binary bodies stay plain handlers.
  Looms' own routes (`/runs/…`) are forwarded to the run by `runsApi`.
- Types shared by the Worker and the web app come from the contract's schemas (`z.infer`), not
  from hand-written interfaces.

## Web app

`apps/web` is TanStack Router + TanStack Query over the typed client in `src/api/client.ts`.
Its pages are put together from the parts in `packages/react` (see "React parts").

- **Reads:** `api.<domain>.<name>.queryOptions(...)`. A page's `loader` awaits
  `queryClient.query({ ...options, staleTime: 'static' })` for what it needs to render (cached
  data is used as it is; the component refreshes it) and the component reads it with
  `useSuspenseQuery`. Secondary data is started, not awaited, with
  `void queryClient.query(options).catch(noop)` and read with `useQuery`. Never fetch in
  `useEffect`. (`ensureQueryData`, `prefetchQuery` and `fetchQuery` are deprecated.)
- **Writes:** `useMutation(api.<domain>.<name>.mutationOptions(...))`, updating or invalidating
  the query cache in `onSuccess`.
- **Navigation:** `<Link>` preloads a page's loaders on intent. A page change waits for its
  loaders with the old page on screen and `NavigationProgress` showing.
- **Search params:** declared with a zod `validateSearch` on the route, read with `useSearch`.
- **Live data** (a run's events) comes through `@swirls/looms/react`, not through queries. A
  page drawn from a run's log awaits `whenRunSynced(runId, userId)` (`src/lib/run-stores.ts`) in
  its route's `beforeLoad`, guarded by `!preload`. It goes in `beforeLoad`, not the loader: a
  loader's result is kept from when the link was hovered and the router shows the page from it
  without waiting, while `beforeLoad` is awaited on every way in.
- **No loading states in pages.** Everything a page shows on arrival is awaited before it
  renders (required data throws to the route's error component; optional data is awaited with
  `.catch(noop)` and read with `useQuery`). The only loading indicator is `NavigationProgress`.
  Data behind an interaction (a popover, a tab, a picker) loads when it is opened.
- **Layout:** `src/routes` holds thin route files that assemble parts from `@shuttle/react`.
  What is left in `src/features` is this app's own: `auth` (sign-in), `desktop` (the desktop
  app's bridge) and `github`. `src/host.ts` makes the app's `ShuttleHost`, `src/shuttle-router.tsx`
  says where each of Shuttle's destinations is, and `routes/_app.tsx` gives both, with who is
  signed in, to `<Shuttle.Provider>`.

## React parts

`packages/react` (`@shuttle/react`) is Shuttle as parts that any host puts together: this
repository's web and desktop apps, and other products. It has four entry points: `.` (the
`Shuttle` parts, hooks and `createShuttleHost`), `./composer` (a message box that loads nothing
else), `./ui` (the plain controls) and `./theme.css`.

- **Host boundary:** nothing in the package knows where it is running. It reaches the backend,
  the host's router, who is signed in and the machine through `src/shuttle`: `useApi()`,
  `useShuttleHost()`, `useTenant()`, `useDevice()`, `Link`, `useNavigate()`, `useLocation()`.
  Links name a destination (`{ page: 'session', sessionId }`), never a path. A function that
  is not a hook takes the `ShuttleHost` as its first argument. It never imports a router, a
  sign-in client, `window.shuttleDesktop`, or anything from `apps/`, other than types from
  the Worker's source through `@worker/*` (until those live in a package of their own).
- **Imports are relative** inside the package, so it resolves the same under any bundler.
- **Three layers**, described for hosts in `docs/parts.md`: hooks, then `src/parts` (what each thing
  does, one element each, with no class names), then `src/look` (Shuttle's own arrangement and
  dress of them). `src/public.ts` is everything a host can import besides the look, and lint
  keeps `src/look` to that and `./ui`: if Shuttle's page needs something, a host gets it too. So
  a new behaviour goes in a hook or a part, and its colours and icons in the look. Never add a
  prop that hides or restyles a piece of the look: a host that wants another arrangement puts
  the parts together itself. `examples/custom-ade` is one that looks nothing like Shuttle, and a
  change to a part should leave both it and Shuttle's own page working. For a test inside a
  session, `src/testing/replayed-session.tsx` draws parts over a recorded one; give each its own
  run id, since stores are kept by id.
- **A part** takes `render` and a `className`, merges its handlers after the host's, says what
  it is doing in `data-` attributes, and draws nothing where it has nothing to do. What would be
  silly to take apart (a diff, a terminal, the model picker) is one part and stays whole.
- **`<Shuttle.Session>`** follows one session and folds its run once; everything inside reads it
  with `useSession()` and takes no session props. Session logic goes in
  `features/sessions/session.tsx` or a hook, never in a host's route. `onOpen` gives a host the
  say in where a file, a page or an agent's events open.
- **Artifact types:** a kind of tab in the artifacts pane is an `ArtifactType` in
  `features/artifacts/artifact-types.tsx` (label, icon, launcher, `render`). The pane, the tab
  strip and the command palette read that list and name no kind themselves. The bar over a browser
  is the look's: whoever draws an artifact passes `toolbar`, and the type puts it inside its own
  `Browser.Root`.
  A host's own type names its kind `<namespace>:<name>` (`acme:designs`), which the contract
  (`CustomArtifactTabKind` in `@shuttle/api`) and the workspace run (`TabKindSchema`) both
  accept; the two patterns must stay the same. The run keeps such a tab without reading it.
- **No assumptions about the host:** a part works with nothing above it but the provider. In
  particular a session works with no workspace (no `Shuttle.Shell`): read the workspace with
  `useOptionalWorkspace()` or `useWorkspaceSessions()`, never `useWorkspace()`, in anything a
  session part draws. The package reads no `import.meta.env`; what differs by environment is
  an option of `createShuttleHost`. `examples/custom-ade` is a host with no workspace, and is
  the place to try a part on its own.
- **Outside this repository** the parts are `@swirls/shuttle`, the only package published from
  here. `@shuttle/api`, `@shuttle/core` and `@shuttle/react` stay private and are what the apps
  use; `packages/shuttle` puts their compiled output together under `@swirls/shuttle/api`,
  `/core/…` and `/react`. The engine goes out the same way, from `@shuttle/engine`,
  `@shuttle/sandbox`, `@shuttle/git` and `@shuttle/runner-protocol`, under
  `@swirls/shuttle/engine`, `/sandbox/…` and `/git/…`. A dependency added to any of them is
  added to `packages/shuttle/package.json` too, as a dependency, or as an optional peer when
  only a host that runs the engine needs it (as `ai` is); `bun run check:package` fails until
  it is. A type
  that is exported has to be nameable in a declaration file, so give a query's options an
  explicit type where the inferred one carries the query library's tags.
- **Changesets:** a pull request that changes `packages/api`, `core`, `react` or `shuttle` in a
  way someone installing `@swirls/shuttle` would see adds one with `bun run changeset`. See
  `RELEASE.md` for how to write one.
- **Controls:** a widget with a keyboard pattern of its own (radio group, tabs, menu, tree) comes
  from `src/components/ui`, never from a plain element given a `role`. Lint
  (`anti-slop/no-hand-built-composite-widgets`) says which control; if none fits, add it there first.
- **Exports:** `src/index.ts` and `src/ui.ts` list what hosts may use. Add to them when a host
  needs something; a host never reaches into `src`.
- **Styles:** `src/theme.css` holds the tokens and the classes the parts use. It tells Tailwind
  to read the package's files, so a host only imports it after `tailwindcss`.
- **Layout:** `src/features/<name>` holds a feature's components, logic and tests;
  `src/components` and `src/lib` hold only what features share.

## TypeScript lint

`bun run lint` runs oxlint type-aware with the anti-slop rules in `tools/oxlint/anti-slop`.

- Decode external data (JSON, fetch bodies, storage, messages, rows) with zod at the boundary. Never cast `any`/`unknown` to a shape; no `!`, identity helpers or bare disables.
- `typeof` only inside type-guard functions. Write explicit comparisons, not truthiness, on strings and numbers.
- `apps/worker/bridge` ships without `node_modules`, so it decodes with `bridge/json.ts` guards, not zod.
- A truly unavoidable cast gets one line: `// oxlint-disable-next-line <rule> -- SAFETY: <invariant>`.

## Standards

What a change is reviewed against. Judge code by what it does, not by what its comments or docs say
it does.

### Design

1. **Every process and package earns its place.** It has its own trust boundary, way to fail, or
   someone who installs it on its own. _Fails when_ one only forwards.
2. **One owner per fact.** The run's log is the record; everything else is derived and can be
   rebuilt. _Fails when_ the engine, the workspace and the UI each work out the same state.
3. **Dependencies point one way:** apps, then engine and react, then sandbox, git, api and core. No
   package knows its host. _Fails when_ one feature forces edits across many packages.
4. **Remote calls expect failure.** Every call to a sandbox, a provider, GitHub or a model has a
   deadline, and a retry policy that matches whether it can be repeated. _Fails when_ one hung call
   blocks the rest of a person's sessions.
5. **Work finishes or says why.** A session, a turn, a command and a launch each reach an end the
   person can see. Stopping one stops it. _Fails when_ a session can wait forever, or an error is
   swallowed.

### State

6. **Reads cost a fixed number of requests.** _Fails when_ a page asks once per session or per file.
7. **Authority is structural.** Access is decided in one place that a route cannot skip. _Fails
   when_ each handler has to remember a check, or two routes answer "may they?" differently.
8. **Growth is bounded.** Logs, terminal output, caches and kept machines have a limit or an end.

### Code

9. **One concept, one implementation.** _Fails when_ there are copies, an old and a new path both
   live, or a Looms feature is made again here.
10. **Deep modules, small interfaces.** A module hides a decision and has one reason to change.
    _Fails when_ a layer only passes through, or an option is never varied.
11. **Nothing superseded stays.** Remove what a change replaces in that change. _Fails when_ code is
    reached only from tests, or keeps a shape no session has any more.
12. **Parse at the edge, trust inside.** Wrong states cannot be written down. _Fails when_ a status
    is free text, two booleans have to agree, or the same check is repeated at each layer.
13. **One way to do each ordinary thing:** errors, config, ids, time, logging, retries and data
    loading. The sections above say which.

### Confidence and operation

14. **Tests prove behaviour cheaply.** Decisions are pure and tested directly. Every sandbox
    provider passes the same tests. _Fails when_ a test checks a mock, or never runs in CI.
15. **Operable by someone who did not write it.** A failed session can be explained from its log
    and traces.
16. **Docs state what is.** _Fails when_ a page describes an old design as current, or a comment
    tells history.

### Rules that follow from them

- **A failed read is not an answer.** A read has three results: found, not there, could not tell.
  The third never deletes a machine, starts another, retries or marks something finished.
- **Never lose a person's work.** Check that work is saved before deleting, replacing or resetting
  the machine that holds it. If you cannot tell, keep the machine.
- **What does not fit in Looms is fixed in Looms,** not worked around here.

Before opening a pull request, read your diff against these. In the description, name any standard
the change leaves worse and why, and say what it removed.
