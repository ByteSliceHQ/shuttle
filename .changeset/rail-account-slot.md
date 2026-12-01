---
'@swirls/shuttle': minor
---

Draw the host's `account` slot on the collapsed sidebar rail as well as in the open sidebar, so the account menu can be reached without expanding it. The new `useSidebarCollapsed()` hook tells what is in the slot which of the two it is being drawn in; a host's account element should render at an icon's width when it returns true.
