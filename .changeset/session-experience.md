---
'@swirls/shuttle': minor
---

A session reads better while agents work, and there is a way to look at one with no backend.

- **Tool cards say what was done.** A burst of tool calls reads "searched once, read 3 files, edited 2 files, ran 1 command" with how long it took, where it read "used 7 tools". While a call is under way it says what it is doing.
- **Scrolling up holds while an agent writes.** A reader who scrolled up during a streamed reply could be pulled back to the end. Now going up always stops the following, "Jump to latest" says how many items have arrived since, and sending a message brings the conversation back to its end.
- **The message box keeps drafts.** What is being written is kept for each session in this browser and is there on the way back. Up in an empty box brings back the last message sent. While an agent is in a turn there is a stop button beside Send; `stop={false}` on `Shuttle.Composer` leaves it out.
- **Less is drawn for each streamed word.** The header, the message box and the artifacts pane no longer draw again with every word an agent writes. `useSession()` is unchanged. A part of your own that shows neither the turns being written nor the raw log can read `useSteadySession()` to get the same saving, and `useStreamingTurns()` gives the turns being written.
- **`createSessionReplay`** plays a recorded session through a host's `fetch` and run store, for working on a page that shows one. `readReplay` reads a recording and `sessionReplayAnswers` answers what a session's own parts ask for. See "Looking at a session without a backend" in the hosting guide.

`Shuttle.Composer` is a new box for each session now, so a half-written message no longer follows the reader from one session to another on a page that changes `id` in place: each session shows its own draft.
