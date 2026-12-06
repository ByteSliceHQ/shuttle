import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

const ITEM = '[role="treeitem"]'

function itemsOf(tree: HTMLElement): HTMLElement[] {
  return [...tree.querySelectorAll<HTMLElement>(ITEM)]
}

/** The folder row a row sits under, if it is not at the top. */
function parentOf(item: HTMLElement): HTMLElement | null {
  return (
    item.closest('[role="group"]')?.parentElement?.querySelector<HTMLElement>(`:scope > ${ITEM}`) ??
    null
  )
}

/**
 * A tree of rows that open and close, such as files in folders. It is one tab stop: Up and Down
 * walk the rows on screen, Right opens a folder or steps into it, Left closes it or steps out
 * to its folder, Home and End go to the ends, and Enter or Space does what a click does.
 */
function Tree({ onKeyDown, onFocus, ...props }: ComponentProps<'ul'>) {
  const ref = useRef<HTMLUListElement>(null)
  // The row Tab comes back to: the one last focused, while it is still on screen.
  const stop = useRef<HTMLElement | null>(null)

  const setStop = (next: HTMLElement | undefined) => {
    const tree = ref.current

    if (tree === null || next === undefined) {
      return
    }

    for (const item of itemsOf(tree)) {
      item.tabIndex = item === next ? 0 : -1
    }

    stop.current = next
  }

  // Rows come and go as folders open and the list is filtered, so the stop is checked each time.
  useLayoutEffect(() => {
    const tree = ref.current

    if (tree === null) {
      return
    }

    const items = itemsOf(tree)
    const kept = stop.current !== null && items.includes(stop.current) ? stop.current : undefined

    setStop(kept ?? items.find((item) => item.ariaSelected === 'true') ?? items[0])
  })

  const move = (event: KeyboardEvent<HTMLUListElement>) => {
    const tree = ref.current

    const from =
      event.target instanceof HTMLElement ? event.target.closest<HTMLElement>(ITEM) : null

    if (tree === null || from === null || event.altKey || event.ctrlKey || event.metaKey) {
      return
    }

    const items = itemsOf(tree)
    const at = items.indexOf(from)
    let to: HTMLElement | null | undefined

    switch (event.key) {
      case 'ArrowDown':
        to = items[at + 1]
        break
      case 'ArrowUp':
        to = at > 0 ? items[at - 1] : undefined
        break
      case 'Home':
        to = items[0]
        break
      case 'End':
        to = items.at(-1)
        break

      case 'ArrowRight':
        if (from.ariaExpanded === 'false') {
          from.click()
        } else if (from.ariaExpanded === 'true') {
          to = items[at + 1]
        }

        break

      case 'ArrowLeft':
        if (from.ariaExpanded === 'true') {
          from.click()
        } else {
          to = parentOf(from)
        }

        break

      default:
        return
    }

    event.preventDefault()
    to?.focus()
  }

  return (
    <ul
      ref={ref}
      role="tree"
      data-slot="tree"
      onKeyDown={(event) => {
        onKeyDown?.(event)

        if (!event.defaultPrevented) {
          move(event)
        }
      }}
      onFocus={(event) => {
        onFocus?.(event)
        setStop(event.target.closest<HTMLElement>(ITEM) ?? undefined)
      }}
      {...props}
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

export { Tree, TreeItem }
