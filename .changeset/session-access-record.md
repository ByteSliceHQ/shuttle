---
'@swirls/shuttle': minor
---

A session opens only for the people its access record names. One with no record, or one that cannot be read, opens for no one and is listed nowhere. Sessions started through `startHeadlessSession` or Shuttle's own routes have a record already. A host that starts a run itself calls `setAccess` first, with `ORGANIZATION_ACCESS` for a session that belongs to the whole organization. Automatic reviews started before this release have no record and stay open to the organization, as they were.
