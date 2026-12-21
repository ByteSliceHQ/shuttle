# A custom ADE

One file, [`src/main.tsx`](src/main.tsx), that puts a development environment together from
Shuttle's parts instead of using Shuttle's own app:

- its own layout (a grid) around `Shuttle.SessionHeader`, `Conversation`, `Composer` and
  `Artifacts`, with no sidebar and no folders
- a part of its own, `StatusStrip`, that reads the session with `useSession()` like the stock
  parts do
- an artifact type of its own, `acme:notes`, offered in the artifacts pane's menu
- a team of its own, in [`worker/team.ts`](worker/team.ts): one agent, the `cartographer`,
  declared with `defineShuttleAgent` and put on a team with `defineTeam`. Its label and
  description come from that declaration, and its icon from the page
  (`createShuttleHost({ agents })`)
- a router adapter for a host with a single page

It talks to a Shuttle Worker on this machine and is signed in as whoever is signed in to
Shuttle's own app there.

```bash
bun run dev                             # in the repository root: the Worker, on 8790
bun run --cwd examples/custom-ade start
```

Then open `http://127.0.0.1:5190/?session=<a session's run id>`.

`&view=preview` shows a page that is not a session view: the session's plan, read with
`useRunProgress`, and its latest steps, read with `useRunSteps`, beside `Shuttle.Artifact`, which
shows the session's browser with the pages its agents opened with `open_preview` and hands what a
person marks on one to this page. None of it is inside a `Shuttle.Session`.

## Its own team

A team is declared where the agents run, so `worker/team.ts` is for a Worker and not for this
page. A Worker offers it by passing its host through `withSurveyTeam`:

```ts
import { withSurveyTeam } from './team'

const host = (env: Env) => withSurveyTeam({ env })
```

A session started there runs on `survey` unless it names another team the host offers. The parts
ask the backend what team a session is on (`GET /sessions/{id}/agents`) and show the cartographer
by the label it was declared with, drawn with the icon `src/main.tsx` gives it. Its team takes
every message directly and has nobody who answers beside the work, so the message box offers
neither a kind to pick nor "Ask without interrupting".

## Without a Worker

`?replay` plays a recorded session instead, with no backend and no sign-in, which is the quick
way to see a change to a part:

- `http://127.0.0.1:5190/?replay` shows the session finished
- `?replay=start` plays it from its beginning, and `?replay=12000` from twelve seconds in
- `&speed=2` plays it faster, `&layout=shuttle` shows it in `Shuttle.SessionLayout` instead of
  this example's own grid
- `&profile` counts what React renders: read `__shuttleProfile` in the console once
  `__shuttleReplay.position()` has passed `__shuttleReplay.duration`

A message sent while it plays is answered by the recording, and the stop button ends the
agent's part of it. The recording is `src/recording.json`, made by
`bun run packages/engine/scripts/record-session.ts > examples/custom-ade/src/recording.json`.

Here it uses `@shuttle/react`, the source in this repository. Anywhere else it is the same file
with `@swirls/shuttle/react` in its place, installed from npm.
