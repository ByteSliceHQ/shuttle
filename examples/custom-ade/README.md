# A custom ADE

A development environment put together from Shuttle's parts that looks nothing like Shuttle: a session
as a page of a notebook. Names are in the margin, work is a sentence under what was said, the message
box is the next line of the page, and one thing at a time opens beside it, with no tabs.

It is here to show what a host can change, and to keep that true. It hides nothing of Shuttle's
page and sets no options on it. It uses only what `@swirls/shuttle/react` exports.

- [`src/notebook/notebook.tsx`](src/notebook/notebook.tsx): the page. `Header`'s parts make the
  masthead, `Conversation`'s the list, and `Shuttle.Session onOpen` says where things open.
- [`src/notebook/entries.tsx`](src/notebook/entries.tsx): what each kind of row looks like. The ones
  it has no opinion on are `Shuttle.rows`.
- [`src/notebook/prompt.tsx`](src/notebook/prompt.tsx): the message box, with everything Shuttle's
  has: files, `@`, asking beside the work, interrupting and the model.
- [`src/notebook/notebook.css`](src/notebook/notebook.css): all of its styling. States are the parts'
  `data-` attributes, and the widgets taken whole get their colours from Shuttle's tokens.
- [`src/main.tsx`](src/main.tsx): the host. A router for a single page, an artifact type of its own
  (`acme:notes`), and the recorded session.
- [`worker/team.ts`](worker/team.ts): a team of its own, with one agent, the `cartographer`, declared
  with `defineShuttleAgent` and put on a team with `defineTeam`. Its label and description come from
  that declaration, and its icon from the page (`createShuttleHost({ agents })`).

[Composing Shuttle's parts](../../docs/parts.md) explains the parts.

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
- `&speed=2` plays it faster, and `&layout=shuttle` shows the same session in Shuttle's own look
  (`Shuttle.SessionLayout`), to compare
- `&profile` counts what React renders: read `__shuttleProfile` in the console once
  `__shuttleReplay.position()` has passed `__shuttleReplay.duration`

A message sent while it plays is answered by the recording, and the stop button ends the
agent's part of it. The recording is `src/recording.json`, made by
`bun run packages/engine/scripts/record-session.ts > examples/custom-ade/src/recording.json`.

Here it uses `@shuttle/react`, the source in this repository. Anywhere else it is the same file
with `@swirls/shuttle/react` in its place, installed from npm.
