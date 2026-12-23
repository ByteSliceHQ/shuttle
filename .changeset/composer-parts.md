---
'@swirls/shuttle': minor
---

The message box comes in parts with no look of their own. `Composer` with `useComposer` is a message box for any page, also at `@swirls/shuttle/react/composer`, which loads nothing else of Shuttle. `SessionComposer` adds what a session has to it: mentions, who a message is for, signing an agent in, and the agent and model pickers. `Shuttle.Composer` is made from them and works as it did. Its `@` menu and its choice of who a message is for are also `Shuttle.MentionMenu` and `Shuttle.RecipientPicker`, for a message box of your own.
