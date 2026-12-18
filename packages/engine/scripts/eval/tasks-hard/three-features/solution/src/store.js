/**
 * Tasks kept in memory. A task is `{ id, title, tags, due, done }`: `tags` is a list of words
 * and `due` is "YYYY-MM-DD" or null.
 */
export function createStore(tasks = []) {
  const byId = new Map(tasks.map((task) => [task.id, { ...task }]))
  const archived = new Set()

  return {
    add(task) {
      byId.set(task.id, { ...task })
    },

    /** The task with this id, archived or not, or null. */
    get(id) {
      return byId.get(id) ?? null
    },

    /** The tasks in the order they were added: the archived ones only when asked for. */
    list(options = {}) {
      const wanted = options.archived === true

      return [...byId.values()].filter((task) => archived.has(task.id) === wanted)
    },

    /** Marks a task done. False when there is no such task. */
    complete(id) {
      const task = byId.get(id)

      if (task === undefined) {
        return false
      }

      task.done = true

      return true
    },

    /** Puts a task away. False when there is no such task or it is archived already. */
    archive(id) {
      if (!byId.has(id) || archived.has(id)) {
        return false
      }

      archived.add(id)

      return true
    },

    /** Brings an archived task back. False when it was not archived. */
    restore(id) {
      return archived.delete(id)
    },
  }
}
