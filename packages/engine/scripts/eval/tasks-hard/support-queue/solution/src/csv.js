const COLUMNS = ['id', 'roomId', 'guestId', 'from', 'to', 'note']

function field(value) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** Bookings as a file for a spreadsheet: a heading line, then one for each. */
export function exportBookings(bookings) {
  const lines = bookings.map((booking) => COLUMNS.map((name) => field(booking[name])).join(','))

  return [COLUMNS.join(','), ...lines].map((line) => `${line}\n`).join('')
}

/** The fields of each line of a file. A field in quotes can hold commas, quotes and new lines. */
function parse(text) {
  const lines = [[]]

  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\n]*))(,|\n)/g)) {
    lines.at(-1).push(quoted === undefined ? plain : quoted.replace(/""/g, '"'))

    if (end === '\n') {
      lines.push([])
    }
  }

  return lines.filter((line) => line.length > 0)
}

/** The rows of an exported file, each an object by the names in its heading. */
export function importBookings(text) {
  const [names, ...lines] = parse(text)

  return lines.map((fields) => Object.fromEntries(names.map((name, at) => [name, fields[at]])))
}
