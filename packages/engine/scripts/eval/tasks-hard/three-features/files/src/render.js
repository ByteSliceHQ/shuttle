/** Tasks as plain text, a line each: "[x] Buy flour (#baking #shop) due 2024-03-09". */
export function renderText(tasks) {
  return tasks
    .map((task) => {
      const box = task.done ? '[x]' : '[ ]'
      const tags = task.tags.length > 0 ? ` (${task.tags.map((tag) => `#${tag}`).join(' ')})` : ''
      const due = task.due === null ? '' : ` due ${task.due}`

      return `${box} ${task.title}${tags}${due}`
    })
    .join('\n')
}
