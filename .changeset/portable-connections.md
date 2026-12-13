---
'@swirls/shuttle': minor
---

Subscription sign-in is a module of the engine. A host mounts `connectionsApi(options)` from `@swirls/shuttle/engine` beside `shuttleApiModules` to serve `/workspace/connections`, with `harnesses` naming the agents people may sign in to (such as `['claude-code', 'codex']`); any other answers 404 and is left out of the listing. It needs `SHUTTLE_CREDENTIALS_KEY` and an identity port that resolves a person. Where sandboxes are personal, sign-in always happens in the person's own sandbox.

The React parts read `GET /capabilities`: on a backend that does not mount `connectionsApi`, `connectionsQuery` answers `NO_CONNECTIONS` (also on a 404), so the agent picker, the message box and `ConnectionsPanel` show no agents to connect and nothing waits for a sign-in. `ConnectionsPanel` no longer names Shuttle's own development setup; a host passes `setupHint` for that. `useSignIn`, `SignInProgress`, `SignInStep`, `SignInPlace`, `useServesConnections` and `NO_CONNECTIONS` are exported for hosts that build their own connect screen.

Breaking for hosts with a `credentials` port: `ownerOf` may return a promise and is asked once per vendor turn, its request has `sponsorConnected` (the agents the sponsor has connected), and `turnCredentials` takes the owner `resolveTurnOwner` worked out. Where sandboxes are personal, a turn goes to the person's own sandbox only when `ownerOf` names that person; a turn an organization pays for stays in the session's sandbox. A message sent by an organization's service (`service_<name>`) is never a sponsor: its turns work for the organization.

Every `agent.turn.usage` is now followed by `shuttle.turn.billed`, the same usage with `payer` (`{ kind: 'person' | 'organization', id }` or `{ kind: 'none' }`), for metering per turn. Session event consumers must accept the new event.

In a sandbox several people's sessions share, a vendor turn for someone with no stored sign-in now stops with "not connected" instead of running on files another person's turn left behind, sign-in files are cleared before each turn and removed after it, and only files the turn placed are read back.
