# Schedules

```js
import { nextRuns } from './src/schedule.js'

nextRuns('0 9 * * MON-FRI', { from: '2024-03-08T15:00:00Z', timeZone: 'America/New_York', count: 2 })
// ['2024-03-11T13:00:00.000Z', '2024-03-12T13:00:00.000Z']
```

`nextRuns(expression, { from, timeZone, count })` answers with the next `count` times the schedule
runs, strictly after `from`, earliest first, each as `Date.prototype.toISOString` writes it and
none of them twice. `from` is an ISO instant. `timeZone` is an IANA name and `UTC` when left out.
`count` is 1 when left out. It looks ten years ahead of `from`: a schedule with fewer runs than
that answers with the ones there are, which may be none.

## The expression

Five fields with spaces between them:

| Field        | Values | Also                                        |
| ------------ | ------ | ------------------------------------------- |
| minute       | 0-59   |                                             |
| hour         | 0-23   |                                             |
| day of month | 1-31   | `L`, the last day of the month              |
| month        | 1-12   | `JAN` to `DEC`, in any case                 |
| day of week  | 0-7    | `SUN` to `SAT`, in any case; 0 and 7 are both Sunday |

A field is one or more parts with commas between them, and matches when any part does. A part is:

- `*`, every value
- `5`, one value
- `5-10`, a range with both ends in it. The first must not be greater than the second.
- any of these with a step: `*/15` is every fifteenth value from the lowest, `10-30/10` is 10, 20
  and 30, and `5/20` starts at 5 and goes on to the highest value the field has.
- `L`, in the day of month only and on its own or as a part of a list (`15,L`), with no step or range

## Days

When the day of month and the day of week both begin with something other than `*`, a day matches
when **either** does: `0 0 13 * FRI` is every 13th and every Friday. When one of them begins with
`*`, a day must match **both**: `0 0 */2 * MON` is Mondays that fall on an odd day of the month.

## Clocks that change

The fields are read on the clock of `timeZone`. What happens when that clock is changed depends on
the hour field.

**When the hour field does not begin with `*`**, the schedule is for a time of day, and must run
once for it:

- A matching time that the clock skips, going forward, runs at the moment the clock changes. If
  several matching times are skipped together they are one run.
- A matching time that the clock shows twice, going back, runs the first time only.

**When the hour field begins with `*`**, the schedule goes by what the clock shows: a time that is
skipped does not run, and a time that is shown twice runs both times.

Clocks do not always change by an hour. Lord Howe Island's (`Australia/Lord_Howe`) change by
thirty minutes.

## Errors

A `RangeError` is thrown when

- there are not five fields. The message is `expected 5 fields, got 4`, with the number there were.
- a field cannot be read or has a value it may not have, or a step that is not a whole number
  greater than 0. The message begins with the field's name as it is in the table, then a colon:
  `day of month: 32`.
- the time zone is not one there is.
