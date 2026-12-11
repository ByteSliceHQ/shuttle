---
'@swirls/shuttle': minor
---

A page that shows a session inside something of its own has less to build. Everything here is new, and a page that uses none of it is unchanged.

- `Shuttle.SessionLayout` takes `composer` (what stands in the message box's place), `agents` and `events` (leave those panes out), `title` (`false` for a page that names the session itself) and `shortcuts` (`false` for a page whose own keys are ⌘K and ⌘J). `Shuttle.SessionHeader` takes `title`, `events` and `shortcuts` to match.
- `Shuttle.Composer` takes `send`, which sends a message in place of the session's own route and is given a `ComposerMessage`, and `disabled`, which says outright whether the box takes a message.
- `Shuttle.Session` takes `onActivity`, told what the session is doing once its log has been read and whenever that changes.
- `createShuttleHost` takes `socketParams`, added to the address of a socket the browser opens by itself (a session's terminal), for a host that signs requests with a ticket and keeps no cookie.

The empty conversation no longer names the Durable Object.
