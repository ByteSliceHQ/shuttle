import type * as EditModule from '@pierre/diffs/edit'
import type { EditorFactory } from '@pierre/diffs/react'

/** The editor is loaded the first time someone edits, and kept for the rest of the visit. */
let editorModule: typeof EditModule | null = null

export async function loadEditor(): Promise<void> {
  editorModule = await import('@pierre/diffs/edit')
}

export const createEditor: EditorFactory<undefined, undefined> = (type, options, key) => {
  if (!editorModule) {
    throw new Error('The editor has not loaded yet')
  }

  return new editorModule.Editor(type, options, key)
}
