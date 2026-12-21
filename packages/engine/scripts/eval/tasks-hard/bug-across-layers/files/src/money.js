/** A price as written in a data file, "12.5" or "12.50", as cents. */
export function toCents(text) {
  return Math.round(Number.parseFloat(text) * 100)
}

/** Cents as text for a person: 123456 is "$1,234.56", -250 is "-$2.50". */
export function formatCents(cents) {
  const sign = cents < 0 ? '-' : ''
  const whole = Math.floor(Math.abs(cents) / 100)
  const fraction = String(Math.abs(cents) % 100).padStart(2, '0')

  return `${sign}$${whole.toLocaleString('en-US')}.${fraction}`
}
