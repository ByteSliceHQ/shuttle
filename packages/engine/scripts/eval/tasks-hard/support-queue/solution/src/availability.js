/** Whether two stays have a night in common. */
function overlaps(a, b) {
  return a.from < b.to && b.from < a.to
}

/** Whether a room is free for a stay, going by the bookings there are. */
export function isFree(bookings, roomId, stay) {
  return !bookings.some(
    (booking) =>
      booking.status !== 'cancelled' && booking.roomId === roomId && overlaps(booking, stay),
  )
}
