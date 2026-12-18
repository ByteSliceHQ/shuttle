/**
 * Gives each file one change at a time. An edit reads a file and writes it back, and an agent asks
 * for several at once: side by side they would all start from the same text, and the last one
 * written would undo the others. Changes to different files do not wait for each other.
 */
export class FileTurns {
  private readonly last = new Map<string, Promise<unknown>>()

  /** Runs `change` after the changes to `path` that were asked for before it, however they end. */
  async take<T>(path: string, change: () => Promise<T>): Promise<T> {
    const file = plainPath(path)
    const before = this.last.get(file) ?? Promise.resolve()
    const turn = before.then(change)
    const over = turn.catch(() => undefined)

    this.last.set(file, over)

    try {
      return await turn
    } finally {
      if (this.last.get(file) === over) {
        this.last.delete(file)
      }
    }
  }
}

/** One spelling for an absolute path, so `/a/./b` and `/a/c/../b` are the file `/a/b`. */
function plainPath(path: string): string {
  const parts: string[] = []

  for (const part of path.split('/')) {
    if (part === '..') {
      parts.pop()
    } else if (part !== '' && part !== '.') {
      parts.push(part)
    }
  }

  return `/${parts.join('/')}`
}
