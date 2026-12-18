/**
 * Tasks kept in memory. A task is `{ id, title, tags, due, done }`: `tags` is a list of words
 * and `due` is "YYYY-MM-DD" or null.
 */
export function createStore(tasks = []) {
  const byId = new Map(tasks.map((task) => [task.id, { ...task }]))

  return {
    add(task) {
      byId.set(task.id, { ...task })
    },

    /** The task with this id, or null. */
    get(id) {
      return byId.get(id) ?? null
    },

    /** Every task, in the order they were added. */
    list() {
      return [...byId.values()]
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
  }
}
