import { isFree } from './availability.js'
import { priceStay } from './pricing.js'

/** The rooms a stay could have, cheapest first, each with what the stay would cost there. */
export function searchRooms(rooms, bookings, stay) {
  return rooms
    .filter((room) => room.sleeps >= stay.guests && isFree(bookings, room.id, stay))
    .map((room) => ({ id: room.id, name: room.name, totalCents: priceStay(room, stay) }))
    .sort((a, b) => a.totalCents - b.totalCents || (a.name < b.name ? -1 : 1))
}
