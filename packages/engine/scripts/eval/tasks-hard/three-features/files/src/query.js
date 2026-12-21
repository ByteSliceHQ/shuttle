/**
 * A search as a person types it, turned into a test for one task. Terms are separated by spaces
 * and all of them must hold. A plain word matches a title that contains it, whatever the case.
 * `is:done` and `is:open` match on whether the task is done.
 */
export function parseQuery(text) {
  const terms = text.split(/\s+/).filter((term) => term !== '')

  const tests = terms.map((term) => {
    if (term === 'is:done') {
      return (task) => task.done
    }

    if (term === 'is:open') {
      return (task) => !task.done
    }

    const word = term.toLowerCase()

    return (task) => task.title.toLowerCase().includes(word)
  })

  return (task) => tests.every((test) => test(task))
}

/** The tasks a search matches. */
export function search(tasks, text) {
  return tasks.filter(parseQuery(text))
}
