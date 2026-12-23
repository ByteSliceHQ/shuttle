import {
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

import { treeStep, type TreeRow } from './tree-keys'

const ITEM = '[role="treeitem"]'

function itemsOf(tree: HTMLElement): HTMLElement[] {
  return [...tree.querySelectorAll<HTMLElement>(ITEM)]
}

/** Read from the attributes, which every browser has; the ARIA properties are newer. */
function rowOf(item: HTMLElement): TreeRow {
  const expanded = item.getAttribute('aria-expanded')

  return {
    level: Number(item.getAttribute('aria-level') ?? 1),
    expanded: expanded === null ? undefined : expanded === 'true',
  }
}

/** Does what a key means from the row that has focus. */
function move(event: KeyboardEvent<HTMLElement>) {
  const from = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>(ITEM) : null

  if (from === null || event.altKey || event.ctrlKey || event.metaKey) {
    return
  }

  const items = itemsOf(event.currentTarget)
  const step = treeStep(event.key, items.map(rowOf), items.indexOf(from))

  if (step === null) {
    return
  }

  event.preventDefault()

  if (step.toggle === true) {
    from.click()
  }

  if (step.focus !== undefined) {
    items[step.focus]?.focus()
  }
}

interface TreeKeys {
  readonly tabIndex: number
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  readonly onFocus: (event: FocusEvent<HTMLElement>) => void
  readonly onBlur: (event: FocusEvent<HTMLElement>) => void
}

/**
 * What makes any element holding `role="treeitem"` rows one tab stop that the arrow keys walk. It is
 * the whole of `Tree`'s keyboard, for a tree that draws its own element.
 */
function useTreeKeys(): TreeKeys {
  // The row Tab comes back to: the one last focused, while it is still on screen.
  const stop = useRef<HTMLElement | null>(null)
  // The tree is the tab stop and hands focus to a row, so Shift+Tab from a row has to get past it.
  const [leaving, setLeaving] = useState(false)

  const enter = (root: HTMLElement) => {
    const items = itemsOf(root)
    const kept = stop.current !== null && items.includes(stop.current) ? stop.current : undefined
    const selected = items.find((item) => item.getAttribute('aria-selected') === 'true')
    const first = kept ?? selected ?? items[0]

    first?.focus()
  }

  return {
    tabIndex: leaving ? -1 : 0,
    onKeyDown: (event) => {
      if (event.defaultPrevented) {
        return
      }

      if (event.key === 'Tab' && event.shiftKey) {
        setLeaving(true)
      } else {
        move(event)
      }
    },
    onFocus: (event) => {
      if (event.target === event.currentTarget) {
        enter(event.currentTarget)
      } else {
        // A button beside a row is not a row, and leaves the one Tab comes back to as it was.
        stop.current = event.target.closest<HTMLElement>(ITEM) ?? stop.current
      }
    },
    onBlur: (event) => {
      if (
        !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
      ) {
        setLeaving(false)
      }
    },
  }
}

/**
 * A tree of rows that open and close, such as files in folders. It is one tab stop: Up and Down
 * walk the rows on screen, Right opens a folder or steps into it, Left closes it or steps out
 * to its folder, Home and End go to the ends, and Enter or Space does what a click does.
 */
function Tree({ onKeyDown, onFocus, onBlur, ...props }: ComponentProps<'ul'>) {
  const keys = useTreeKeys()

  return (
    <ul
      {...props}
      role="tree"
      data-slot="tree"
      tabIndex={keys.tabIndex}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        keys.onKeyDown(event)
      }}
      onFocus={(event) => {
        onFocus?.(event)
        keys.onFocus(event)
      }}
      onBlur={(event) => {
        onBlur?.(event)
        keys.onBlur(event)
      }}
    />
  )
}

/**
 * One row of a `Tree`. A folder says whether it is open with `expanded` and gives the rows
 * inside it as `group` while it is; a row with neither is a leaf.
 */
function TreeItem({
  level,
  expanded,
  selected,
  onActivate,
  group,
  className,
  style,
  title,
  children,
}: {
  /** How deep the row is, from 1. */
  level: number
  expanded?: boolean
  selected?: boolean
  /** A click, Enter or Space: open the file, or open and close the folder. */
  onActivate: () => void
  group?: ReactNode
  className?: string
  style?: CSSProperties
  title?: string
  children: ReactNode
}) {
  return (
    <li role="none">
      <button
        type="button"
        role="treeitem"
        data-slot="tree-item"
        aria-level={level}
        aria-expanded={expanded}
        aria-selected={selected}
        // Focus reaches a row through the tree, which is the tab stop.
        tabIndex={-1}
        onClick={onActivate}
        className={className}
        style={style}
        title={title}
      >
        {children}
      </button>
      {expanded === true && group !== undefined ? <ul role="group">{group}</ul> : null}
    </li>
  )
}

export { Tree, TreeItem, useTreeKeys }
