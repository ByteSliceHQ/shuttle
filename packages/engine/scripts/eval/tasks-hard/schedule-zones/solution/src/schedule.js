const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, words: MONTHS },
  { name: 'day of week', min: 0, max: 7, words: WEEKDAYS },
]

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

function parseField(text, { name, min, max, words = [] }) {
  const values = new Set()
  let last = false

  const refuse = () => {
    throw new RangeError(`${name}: ${text}`)
  }

  const valueOf = (part) => {
    const word = words.indexOf(part.toUpperCase())
    const value = word === -1 ? (/^\d+$/.test(part) ? Number(part) : Number.NaN) : word + min

    return value >= min && value <= max ? value : refuse()
  }

  for (const part of text.split(',')) {
    if (part === 'L' && name === 'day of month') {
      last = true
      continue
    }

    const [range, step, ...more] = part.split('/')

    if (more.length > 0 || (step !== undefined && !(/^\d+$/.test(step) && Number(step) > 0))) {
      refuse()
    }

    const ends = range.split('-')
    let from = min
    let to = max

    if (range !== '*') {
      if (ends.length > 2) {
        refuse()
      }

      from = valueOf(ends[0])
      to = ends.length === 2 ? valueOf(ends[1]) : step === undefined ? from : max
    }

    if (from > to) {
      refuse()
    }

    for (let value = from; value <= to; value += Number(step ?? 1)) {
      values.add(value)
    }
  }

  return { values, last, star: text.startsWith('*') }
}

function parse(expression) {
  const texts = expression.split(/\s+/).filter((text) => text !== '')

  if (texts.length !== FIELDS.length) {
    throw new RangeError(`expected 5 fields, got ${texts.length}`)
  }

  const [minute, hour, date, month, weekday] = texts.map((text, at) => parseField(text, FIELDS[at]))

  if (weekday.values.has(7)) {
    weekday.values.add(0)
  }

  return { minute, hour, date, month, weekday }
}

/** The zone's clock: how far it is ahead of UTC, and when it shows a local time. */
function clockOf(timeZone) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  })

  function offsetAt(instant) {
    const parts = Object.fromEntries(
      format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]),
    )

    const shown = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    )

    return shown - Math.floor(instant / 1000) * 1000
  }

  /** The instants at which the clock shows `local`, earliest first, and when it skipped it. */
  function whenShown(local) {
    const before = offsetAt(local - DAY)
    const after = offsetAt(local + DAY)

    const shown = [...new Set([before, after])]
      .map((offset) => local - offset)
      .filter((instant) => instant + offsetAt(instant) === local)
      .sort((a, b) => a - b)

    if (shown.length > 0) {
      return { shown, changed: null }
    }

    let low = local - DAY
    let high = local + DAY

    while (high - low > 1000) {
      const middle = Math.floor((low + high) / 2000) * 1000

      if (offsetAt(middle) === before) {
        low = middle
      } else {
        high = middle
      }
    }

    return { shown, changed: high }
  }

  return { offsetAt, whenShown }
}

function dayMatches({ date, month, weekday }, day) {
  const at = new Date(day)

  if (!month.values.has(at.getUTCMonth() + 1)) {
    return false
  }

  const isLast = new Date(day + DAY).getUTCDate() === 1
  const byDate = date.values.has(at.getUTCDate()) || (date.last && isLast)
  const byWeekday = weekday.values.has(at.getUTCDay())

  return date.star || weekday.star ? byDate && byWeekday : byDate || byWeekday
}

/** The next times a schedule runs. See docs/schedule.md. */
export function nextRuns(expression, { from, timeZone = 'UTC', count = 1 }) {
  const schedule = parse(expression)
  const clock = clockOf(timeZone)
  const start = Date.parse(from)
  const limit = new Date(start)

  limit.setUTCFullYear(limit.getUTCFullYear() + 10)

  const ascending = (a, b) => a - b
  const hours = [...schedule.hour.values].sort(ascending)
  const minutes = [...schedule.minute.values].sort(ascending)
  const found = new Set()
  const firstDay = Math.floor((start + clock.offsetAt(start)) / DAY) * DAY - DAY

  for (let day = firstDay; day <= limit.getTime() + DAY && found.size < count; day += DAY) {
    if (!dayMatches(schedule, day)) {
      continue
    }

    const today = []

    for (const hour of hours) {
      for (const minute of minutes) {
        const { shown, changed } = clock.whenShown(day + (hour * 60 + minute) * MINUTE)

        if (schedule.hour.star) {
          today.push(...shown)
        } else {
          today.push(shown[0] ?? changed)
        }
      }
    }

    for (const instant of today.sort(ascending)) {
      if (instant > start && instant <= limit.getTime()) {
        found.add(instant)
      }
    }
  }

  return [...found]
    .sort(ascending)
    .slice(0, count)
    .map((instant) => new Date(instant).toISOString())
}
