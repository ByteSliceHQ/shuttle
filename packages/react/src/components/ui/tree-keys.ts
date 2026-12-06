/** One row of a tree as the keyboard sees it, in the order the rows are on screen. */
export interface TreeRow {
  /** How deep the row is, from 1. */
  readonly level: number
  /** Whether a folder is open. Undefined for a row that does not open. */
  readonly expanded: boolean | undefined
}

/** What a key does from a row: move focus to another row, or open or close the row itself. */
export interface TreeStep {
  readonly focus?: number
  readonly toggle?: true
}

/** The folder a row sits under: the nearest row above it that is less deep. */
function parentOf(rows: readonly TreeRow[], at: number): number | undefined {
  const level = rows[at]?.level ?? 0

  for (let index = at - 1; index >= 0; index -= 1) {
    if ((rows[index]?.level ?? 0) < level) {
      return index
    }
  }

  return undefined
}

function within(rows: readonly TreeRow[], index: number | undefined): TreeStep {
  return index !== undefined && index >= 0 && index < rows.length ? { focus: index } : {}
}

/**
 * What `key` does when the row at `at` has focus, or null when the tree leaves the key alone.
 * A key the tree takes but that has nowhere to go (Down on the last row) is an empty step.
 */
export function treeStep(key: string, rows: readonly TreeRow[], at: number): TreeStep | null {
  const row = rows[at]

  if (row === undefined) {
    return null
  }

  switch (key) {
    case 'ArrowDown':
      return within(rows, at + 1)
    case 'ArrowUp':
      return within(rows, at - 1)
    case 'Home':
      return within(rows, 0)
    case 'End':
      return within(rows, rows.length - 1)

    case 'ArrowRight':
      if (row.expanded === false) {
        return { toggle: true }
      }

      // Into an open folder, which has nothing to step into when it is empty.
      return row.expanded === true && (rows[at + 1]?.level ?? 0) > row.level
        ? { focus: at + 1 }
        : {}

    case 'ArrowLeft':
      return row.expanded === true ? { toggle: true } : within(rows, parentOf(rows, at))
    default:
      return null
  }
}
