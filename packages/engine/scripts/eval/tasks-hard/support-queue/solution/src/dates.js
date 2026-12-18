const DAY = 24 * 60 * 60 * 1000

/** "2024-03-08" as a Date, in UTC: a day there is always 24 hours long. */
function toDate(day) {
  const [year, month, date] = day.split('-').map(Number)

  return new Date(Date.UTC(year, month - 1, date))
}

/** A Date as "2024-03-08". */
function toDay(date) {
  return date.toISOString().slice(0, 10)
}

export function addDays(day, count) {
  const date = toDate(day)

  date.setUTCDate(date.getUTCDate() + count)

  return toDay(date)
}

/** How many days `to` is after `from`. Less than zero when it is before it. */
export function daysBetween(from, to) {
  return (toDate(to) - toDate(from)) / DAY
}

/** Each night of a stay, by the day it begins on. */
export function nightsOf(from, to) {
  return Array.from({ length: daysBetween(from, to) }, (_, index) => addDays(from, index))
}

/** 0 for Sunday to 6 for Saturday. */
export function weekdayOf(day) {
  return toDate(day).getUTCDay()
}
