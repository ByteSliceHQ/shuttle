---
'@swirls/shuttle': minor
---

Shuttle runs on `@swirls/looms` 0.34.0, which it pins exactly. A host on Shuttle moves to Looms 0.34.0 with it, and takes on its breaking changes: agent sessions are renamed inboxes (`agent.session.*` events are now `agent.inbox.*`, which Shuttle's session and playbook threads read), and a WebSocket subscription carries its read grant as the socket's subprotocol rather than in its URL. Live subscriptions now ping their socket every 30 seconds and reopen one that went silent.
