/** Where the keyboard was in the workspace viewer when its file tree was shown or hidden. */
export type FocusOrigin = 'toggle' | 'elsewhere'

/** A place in the viewer that can take focus: the tree button, the open file's tab, the tree. */
export type FocusTarget = 'toggle' | 'tab' | 'tree'

/**
 * Where focus goes once the file tree has been shown or hidden, in order of preference. The
 * change redraws the part of the viewer that had focus, which would otherwise drop it to the
 * page.
 *
 * The button that shows and hides the tree keeps focus while it is still on screen. It is not
 * when there is room for only the tree, and then focus goes into the tree it opened. Anything
 * else that hid the tree did so to show a file, so focus goes to that file's tab.
 */
export function focusAfterTree(
  origin: FocusOrigin,
  view: { treeShown: boolean; sideBySide: boolean },
): FocusTarget[] {
  // With the tree up and no room beside it, the files and their strip are not drawn.
  if (view.treeShown && !view.sideBySide) {
    return ['tree']
  }

  if (origin === 'toggle') {
    return ['toggle', 'tab', 'tree']
  }

  return view.treeShown ? ['tree', 'toggle'] : ['tab', 'toggle']
}
