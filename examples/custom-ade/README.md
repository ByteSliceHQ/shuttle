# A custom ADE

One file, [`src/main.tsx`](src/main.tsx), that puts a development environment together from
Shuttle's parts instead of using Shuttle's own app:

- its own layout (a grid) around `Shuttle.SessionHeader`, `Conversation`, `Composer` and
  `Artifacts`, with no sidebar and no folders
- a part of its own, `StatusStrip`, that reads the session with `useSession()` like the stock
  parts do
- an artifact type of its own, `acme:notes`, offered in the artifacts pane's menu
- a router adapter for a host with a single page

It talks to a Shuttle Worker on this machine and is signed in as whoever is signed in to
Shuttle's own app there.

```bash
bun run dev                             # in the repository root: the Worker, on 8790
bun run --cwd examples/custom-ade start
```

Then open `http://127.0.0.1:5190/?session=<a session's run id>`.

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
