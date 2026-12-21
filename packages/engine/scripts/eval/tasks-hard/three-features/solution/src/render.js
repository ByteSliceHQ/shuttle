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

const row = (cells) => `| ${cells.join(' | ')} |`

/** Tasks as a Markdown table: done, title, tags, due. */
export function renderMarkdown(tasks) {
  return [
    row(['Done', 'Title', 'Tags', 'Due']),
    row(['---', '---', '---', '---']),
    ...tasks.map((task) =>
      row([
        task.done ? 'x' : '',
        task.title.replace(/\|/g, '\\|'),
        task.tags.join(', '),
        task.due ?? '',
      ]),
    ),
  ].join('\n')
}
