/** The sum of some sales, in cents. A refund is a sale with negative cents. */
export function sumCents(entries) {
  return entries.reduce((sum, entry) => sum + entry.cents, 0)
}

/** Cents as text for a person: 123456 is "$1,234.56". */
export function formatCents(cents) {
  const sign = cents < 0 ? '-' : ''
  const whole = Math.floor(Math.abs(cents) / 100)
  const fraction = String(Math.abs(cents) % 100).padStart(2, '0')

  return `${sign}$${whole.toLocaleString('en-US')}.${fraction}`
}
