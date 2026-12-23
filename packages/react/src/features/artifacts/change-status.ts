import type { ChangeStatus } from '@shuttle/api'

/** What happened to a file, in a word. */
export const changeLabels: Record<ChangeStatus, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
}
