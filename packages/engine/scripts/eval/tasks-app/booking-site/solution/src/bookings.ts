import { Database } from 'bun:sqlite'

import { BOATS, freeByHour, HOURS, totalCents, type Boat, type BookingRequest } from './rules'

export interface Booking {
  id: number
  boat: string
  date: string
  startHour: number
  hours: number
  quantity: number
  name: string
  email: string
  totalCents: number
  status: 'booked' | 'cancelled'
}

export class Bookings {
  readonly #db: Database

  constructor(path: string) {
    this.#db = new Database(path, { create: true })

    this.#db.run(`create table if not exists bookings (
      id integer primary key, boat text not null, date text not null, startHour integer not null,
      hours integer not null, quantity integer not null, name text not null, email text not null,
      totalCents integer not null, status text not null)`)
  }

  on(date: string): Booking[] {
    return this.#db
      .query<Booking, [string]>('select * from bookings where date = ? order by startHour, id')
      .all(date)
  }

  free(date: string, boat: Boat): Record<number, number> {
    return freeByHour(
      boat.count,
      this.on(date).filter((made) => made.boat === boat.id && made.status === 'booked'),
    )
  }

  availability(date: string) {
    return {
      date,
      boats: Object.fromEntries(BOATS.map((boat) => [boat.id, this.free(date, boat)])),
    }
  }

  /** Books it, or answers null when an hour of it has too few boats. No other request runs between. */
  book({ boat, ...request }: BookingRequest): Booking | null {
    const free = this.free(request.date, boat)
    const end = request.startHour + request.hours

    const fits = HOURS.filter((hour) => hour >= request.startHour && hour < end).every(
      (hour) => (free[hour] ?? 0) >= request.quantity,
    )

    if (!fits) {
      return null
    }

    return this.#db
      .query<Booking, (string | number)[]>(
        `insert into bookings (boat, date, startHour, hours, quantity, name, email, totalCents, status)
         values (?, ?, ?, ?, ?, ?, ?, ?, 'booked') returning *`,
      )
      .get(
        boat.id,
        request.date,
        request.startHour,
        request.hours,
        request.quantity,
        request.name,
        request.email,
        totalCents(boat.pricePerHourCents, request.hours, request.quantity),
      )
  }

  cancel(id: number): Booking | null {
    return this.#db
      .query<Booking, [number]>("update bookings set status = 'cancelled' where id = ? returning *")
      .get(id)
  }
}
