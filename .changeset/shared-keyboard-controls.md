---
'@swirls/shuttle': minor
---

Radio groups, tab strips, the pull request inbox's repository filter, the "where this session runs" menu and the workspace's file tree now work from the keyboard as their roles promise: one tab stop each, arrow keys to move, Home and End to jump. They were plain buttons with a `role` before, reached only with Tab. Nothing looks different.

The controls behind them are exported from the `ui` entry point for a host's own pages: `RadioGroup` and `RadioGroupItem`, `SegmentedControl`, `ToggleGroup` and `ToggleGroupItem`, `Tabs`, `TabsList`, `TabsTrigger` and `TabsContent` (with `variant="plain"` for a strip that draws itself), `DropdownMenuRadioRow`, and `Tree` and `TreeItem`.

In the model picker, the arrow keys walk the agents on the left and Enter or Space opens one. In the comparison picker the choices are plain buttons, marked with `aria-current`, where they claimed to be menu items.

A `RadioGroup` takes `activation="manual"` for a choice that is saved or acted on as it is made: the arrow keys then only move, and Space or Enter picks. The sharing popover's visibility uses it, so an arrow key no longer changes who can see a session. Style the chosen `RadioGroupItem` with `aria-checked:`, which both kinds of group set.
