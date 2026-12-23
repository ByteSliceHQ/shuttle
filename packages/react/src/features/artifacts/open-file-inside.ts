import type * as EditModule from '@pierre/diffs/edit'
import { createContext, useContext } from 'react'

import type { FileDiagnostic } from '@shuttle/api'

import type { OpenFileValue } from './open-file-root'

/**
 * What the open file's own parts share. It is apart from what a host can read, whose types must not
 * need the editor's: those need Node's, which a page may not have.
 */

/** Why there is no text to show, for the view to say. */
export interface FileTrouble {
  readonly kind: 'missing' | 'binary'
  readonly title: string
  readonly detail: string
}

/** What only the view of the file needs. */
export interface OpenFileInside extends OpenFileValue {
  readonly trouble: FileTrouble | null
  readonly file: { readonly name: string; readonly contents: string } | null
  readonly oldFile: { readonly name: string; readonly contents: string } | null
  /** The changes as a patch, where the file as it was is not known. Null where it is. */
  readonly patch: string | null
  readonly truncated: boolean
  readonly diagnostics: readonly FileDiagnostic[]
  readonly editorOptions: {
    readonly onAttach: (attached: EditModule.Editor<'file', FileDiagnostic[]>) => void
  }
  readonly typed: (text: string) => void
  /** Whether an edit that ends is kept or thrown away. */
  readonly decide: () => 'accept' | 'reject'
}

export const OpenFileContext = createContext<OpenFileInside | null>(null)

export function useOpenFileInside(): OpenFileInside {
  const file = useContext(OpenFileContext)

  if (file === null) {
    throw new Error('This part must be inside <OpenFile.Root>')
  }

  return file
}
