/** Cents as text for a person: 123456 is "$1,234.56". */
export function formatCents(cents) {
  const sign = cents < 0 ? '-' : ''
  const whole = Math.floor(Math.abs(cents) / 100)

  return `${sign}$${whole.toLocaleString('en-US')}.${String(Math.abs(cents) % 100).padStart(2, '0')}`
}

/** The invoice for a booking, as text. */
export function renderInvoice(booking, room) {
  return [
    `Booking ${booking.id}: ${room.name}`,
    `${booking.from} to ${booking.to}, ${booking.guests} guests`,
    `Total ${formatCents(booking.totalCents)}`,
  ].join('\n')
}
