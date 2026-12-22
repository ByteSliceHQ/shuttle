---
'@swirls/shuttle': patch
---

An agent waiting for a helper reads its report as soon as it arrives.

Agents slept in the shell until a helper was done, which held their turn open and left a finished report unread for minutes. They are now told to end their turn, which the report wakes, and the `bash` tool refuses a command that does nothing but sleep for more than ten seconds. A command that also checks for something still runs.
