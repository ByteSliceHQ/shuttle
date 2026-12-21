/** The people who have booked, each known by their email. */
export function createGuests() {
  const byEmail = new Map()

  return {
    /** The guest with this email, added if they are new. */
    findOrAdd({ name, email }) {
      if (!byEmail.has(email)) {
        byEmail.set(email, { id: `g${byEmail.size + 1}`, name, email })
      }

      return { ...byEmail.get(email) }
    },

    /** The guest with this email, or null. */
    find(email) {
      const guest = byEmail.get(email)

      return guest === undefined ? null : { ...guest }
    },

    count() {
      return byEmail.size
    },
  }
}
