const DUE_BEFORE = /^due:before:(\d{4}-\d{2}-\d{2})$/

function termTest(term) {
  if (term === 'is:done') {
    return (task) => task.done
  }

  if (term === 'is:open') {
    return (task) => !task.done
  }

  const due = DUE_BEFORE.exec(term)

  if (due !== null) {
    return (task) => task.due !== null && task.due < due[1]
  }

  if (term.startsWith('tag:')) {
    const name = term.slice('tag:'.length).toLowerCase()

    return (task) => task.tags.some((tag) => tag.toLowerCase() === name)
  }

  const word = term.toLowerCase()

  return (task) => task.title.toLowerCase().includes(word)
}

/**
 * A search as a person types it, turned into a test for one task. Terms are separated by spaces
 * and all of them must hold. A plain word matches a title that contains it, whatever the case.
 * `is:done` and `is:open` match on whether the task is done, `tag:NAME` on a tag, and
 * `due:before:YYYY-MM-DD` on the due date. A `-` in front of a word or a tag turns it round.
 */
export function parseQuery(text) {
  const terms = text.split(/\s+/).filter((term) => term !== '')

  const tests = terms.map((term) => {
    if (term.startsWith('-') && term.length > 1) {
      const inner = termTest(term.slice(1))

      return (task) => !inner(task)
    }

    return termTest(term)
  })

  return (task) => tests.every((test) => test(task))
}

/** The tasks a search matches. */
export function search(tasks, text) {
  return tasks.filter(parseQuery(text))
}
