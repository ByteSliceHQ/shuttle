---
'@swirls/shuttle': minor
---

The parts' radio groups, tab strips, filters and pickers now work from the keyboard as their roles promise: one tab stop each, arrow keys to move, Home and End to jump. They were plain buttons with a `role` before. Nothing looks different.

The controls behind them are exported from the `ui` entry point for a host's own pages: `RadioGroup` and `RadioGroupItem`, `SegmentedControl`, `ToggleGroup` and `ToggleGroupItem`, `Tabs`, `TabsList`, `TabsTrigger` and `TabsContent`, and `DropdownMenuRadioRow`.

- `RadioGroup` takes `activation="manual"` for a choice that is saved as it is made: the arrow keys only move, and Space or Enter picks. The sharing popover uses it, so an arrow key no longer changes who can see a session. Style the chosen `RadioGroupItem` with `aria-checked:`.
- `TabsTrigger` takes `onClose`: Delete or Backspace on the focused tab calls it. Open files and artifact tabs close this way, and their close buttons are out of the tab order.
- `Tabs` takes `variant="plain"` for a strip that draws itself.
- `ToggleGroup` takes `type="single"` or `type="multiple"`, as Radix's does.
