import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn'

/**
 * A row of toggles that is one tab stop: the arrow keys move along the row without choosing,
 * and Space or Enter chooses. With `type="single"` at most one is on, and pressing the one that
 * is on turns it off (`value` is then `''`); with `type="multiple"` each is on or off by itself
 * and `value` lists the ones that are on. The items carry no look of their own: style them by
 * `data-state` (`on` or `off`).
 */
function ToggleGroup(props: ComponentProps<typeof ToggleGroupPrimitive.Root>) {
  return <ToggleGroupPrimitive.Root data-slot="toggle-group" {...props} />
}

function ToggleGroupItem({
  className,
  ...props
}: ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      className={cn('outline-none', className)}
      {...props}
    />
  )
}

export { ToggleGroup, ToggleGroupItem }
