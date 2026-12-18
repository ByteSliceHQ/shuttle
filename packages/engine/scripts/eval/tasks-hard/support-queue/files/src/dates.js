const DAY = 24 * 60 * 60 * 1000

/** "2024-03-08" as a Date. */
function toDate(day) {
  const [year, month, date] = day.split('-').map(Number)

  return new Date(year, month - 1, date)
}

/** A Date as "2024-03-08". */
function toDay(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')

  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, '0')}`
}

export function addDays(day, count) {
  const date = toDate(day)

  date.setDate(date.getDate() + count)

  return toDay(date)
}

/** How many days `to` is after `from`. Less than zero when it is before it. */
export function daysBetween(from, to) {
  return Math.floor((toDate(to) - toDate(from)) / DAY)
}

/** Each night of a stay, by the day it begins on. */
export function nightsOf(from, to) {
  return Array.from({ length: daysBetween(from, to) }, (_, index) => addDays(from, index))
}

/** 0 for Sunday to 6 for Saturday. */
export function weekdayOf(day) {
  return toDate(day).getDay()
}
