import { useCallback, useEffect, useRef } from 'react'
import { usePanelRef, type PanelImperativeHandle, type PanelSize } from 'react-resizable-panels'

/**
 * Keeps a collapsible panel in step with whether its pane is open. Dragging a panel shut or
 * open reports back through `onResize`, so the toggle and the drag never disagree.
 */
export function useCollapsiblePanel({
  open,
  onOpenChange,
  preferredSize,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The size to open at the first time, before the reader has sized the panel themself. */
  preferredSize: string
}) {
  const panelRef = usePanelRef()
  const wanted = useRef(open)
  // The size to reopen at: the last one the panel had while open, as a percentage.
  const lastSize = useRef<number | null>(null)

  // The panel handle this hook last looked at. A panel that has only just mounted already has
  // the right size from `defaultSize`, and its group has not registered it yet, so asking it
  // anything throws.
  const seen = useRef<PanelImperativeHandle | null>(null)

  // Runs after every render, not only when `open` changes: the panel unmounts and remounts when
  // the layout changes, and this is how the hook notices. Each check is a no-op once in step.
  useEffect(() => {
    wanted.current = open
    const panel: PanelImperativeHandle | null = panelRef.current

    if (seen.current !== panel) {
      seen.current = panel

      return
    }

    if (!panel) {
      return
    }

    try {
      if (!open) {
        if (!panel.isCollapsed()) {
          panel.collapse()
        }
      } else if (panel.isCollapsed()) {
        panel.resize(lastSize.current === null ? preferredSize : `${lastSize.current}%`)
      }
    } catch {
      // The group is between layouts. The next render brings the panel back in step.
    }
  })

  const onResize = useCallback(
    (size: PanelSize, _id: string | number | undefined, previous: PanelSize | undefined) => {
      const nowOpen = size.asPercentage > 0

      if (nowOpen) {
        lastSize.current = size.asPercentage
      }

      // Only a drag disagrees with what was asked for; that is the reader's own choice.
      if (previous !== undefined && nowOpen !== wanted.current) {
        onOpenChange(nowOpen)
      }
    },
    [onOpenChange],
  )

  return { panelRef, onResize, defaultSize: open ? preferredSize : '0' }
}
