export const BOATS = [
  { id: 'single', name: 'Single kayak', count: 8, pricePerHourCents: 2000 },
  { id: 'double', name: 'Double kayak', count: 5, pricePerHourCents: 3200 },
  { id: 'canoe', name: 'Canoe', count: 3, pricePerHourCents: 3800 },
] as const

export type Boat = (typeof BOATS)[number]

export const OPENS = 9
export const CLOSES = 18

export interface BookingRequest {
  readonly boat: Boat
  readonly date: string
  readonly startHour: number
  readonly hours: number
  readonly quantity: number
  readonly name: string
  readonly email: string
}

/** The hours a rental can start in: 9 to 17. */
export const HOURS = Array.from({ length: CLOSES - OPENS }, (_, index) => OPENS + index)

export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }

  const date = new Date(`${value}T00:00:00Z`)

  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}

export function totalCents(price: number, hours: number, quantity: number): number {
  const full = price * hours * quantity

  return hours >= 3 ? Math.round((full * 85) / 100) : full
}

/** How many of `count` are free in each hour, given the rentals that are out. */
export function freeByHour(
  count: number,
  rentals: readonly { startHour: number; hours: number; quantity: number }[],
): Record<number, number> {
  return Object.fromEntries(
    HOURS.map((hour) => [
      hour,
      rentals
        .filter((rental) => rental.startHour <= hour && hour < rental.startHour + rental.hours)
        .reduce((free, rental) => free - rental.quantity, count),
    ]),
  )
}

const isWhole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1

/** A booking request that keeps every rule, or why it does not. */
export function readRequest(body: unknown): BookingRequest | { readonly error: string } {
  if (typeof body !== 'object' || body === null) {
    return { error: 'Send the booking as JSON.' }
  }

  const {
    boat: id,
    date,
    startHour,
    hours,
    quantity,
    name,
    email,
  } = Object.fromEntries(Object.entries(body))

  const boat = BOATS.find((one) => one.id === id)

  if (boat === undefined) return { error: 'Choose one of our boats.' }
  if (!isDate(date)) return { error: 'Choose a real date.' }

  if (!isWhole(startHour) || !isWhole(hours) || !isWhole(quantity)) {
    return { error: 'Start hour, hours and quantity are whole numbers of at least 1.' }
  }

  if (startHour < OPENS || startHour + hours > CLOSES) {
    return { error: 'We are open from 9:00 to 18:00.' }
  }

  if (typeof name !== 'string' || name.trim() === '') return { error: 'Tell us your name.' }

  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email)) {
    return { error: 'Give an email we can reach you at.' }
  }

  return { boat, date, startHour, hours, quantity, name, email }
}
