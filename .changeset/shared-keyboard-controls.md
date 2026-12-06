---
'@swirls/shuttle': minor
---

Radio groups, tab strips, the pull request inbox's repository filter, the workspace's comparison picker and the "where this session runs" menu now work from the keyboard as their roles promise: one tab stop each, arrow keys to move, Home and End to jump. They were plain buttons with a `role` before, reached only with Tab. Nothing looks different.

The controls behind them are exported from the `ui` entry point for a host's own pages: `RadioGroup` and `RadioGroupItem`, `SegmentedControl`, `ToggleGroup` and `ToggleGroupItem`, `Tabs`, `TabsList`, `TabsTrigger` and `TabsContent` (with `variant="plain"` for a strip that draws itself) and `DropdownMenuRadioRow`.

In the model picker, the arrow keys walk the agents on the left and Enter or Space opens one. The comparison picker is a radio group where it claimed to be a menu: the arrow keys, Home and End walk every comparison, Enter or Space picks one and closes it, and Down from the branch search steps into the branches found.

A `RadioGroup` takes `activation="manual"` for a choice that is saved or acted on as it is made: the arrow keys then only move, and Space or Enter picks. The sharing popover's visibility uses it, so an arrow key no longer changes who can see a session. Style the chosen `RadioGroupItem` with `aria-checked:`, which both kinds of group set.

Open files and artifact tabs close from the keyboard: Delete or Backspace on the focused tab closes it, and focus moves to the tab now in front. Their close buttons are out of the tab order, so a strip is one stop to tab past however many tabs it holds. The artifact tabs are a real tab list now; the arrows move along them and Enter or Space opens one. `TabsTrigger` takes `onClose` for this.

The media pane's filter and a review's verdict are radio groups, and the events page's column toggles are one tab stop walked with the arrow keys. `ToggleGroup` takes `type="single"` or `type="multiple"`, as Radix's does.
