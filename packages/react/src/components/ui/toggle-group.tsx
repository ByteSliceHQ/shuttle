import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn'

/**
 * A row of filters where at most one is on, and pressing the one that is on turns it off
 * (`value` is then `''`). One tab stop; the arrow keys move along the row without choosing, and
 * Space or Enter chooses. The items carry no look of their own: style them by `data-state`
 * (`on` or `off`).
 */
function ToggleGroup({
  className,
  ...props
}: Omit<Extract<ComponentProps<typeof ToggleGroupPrimitive.Root>, { type: 'single' }>, 'type'>) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      type="single"
      className={className}
      {...props}
    />
  )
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
