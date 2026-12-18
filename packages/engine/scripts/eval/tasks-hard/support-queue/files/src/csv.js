const COLUMNS = ['id', 'roomId', 'guestId', 'from', 'to', 'note']

function field(value) {
  return value.includes(',') ? `"${value}"` : value
}

/** Bookings as a file for a spreadsheet: a heading line, then one for each. */
export function exportBookings(bookings) {
  const lines = bookings.map((booking) => COLUMNS.map((name) => field(booking[name])).join(','))

  return [COLUMNS.join(','), ...lines].map((line) => `${line}\n`).join('')
}

/** The rows of an exported file, each an object by the names in its heading. */
export function importBookings(text) {
  const [heading, ...lines] = text.split('\n').filter((line) => line !== '')
  const names = heading.split(',')

  return lines.map((line) => {
    const fields = line.match(/("[^"]*"|[^,]*)(,|$)/g).map((each) => each.replace(/,$/, ''))

    return Object.fromEntries(names.map((name, at) => [name, fields[at].replace(/^"|"$/g, '')]))
  })
}
