import { RadioGroup as RadioGroupPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn'

/**
 * One choice out of a few that stays on screen: a `radiogroup` with one tab stop, where the
 * arrow keys move to the next choice and pick it. The items carry no look of their own; style
 * them by `data-state` (`checked` or `unchecked`). For a compact switch use `SegmentedControl`.
 */
function RadioGroup({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return <RadioGroupPrimitive.Root data-slot="radio-group" className={className} {...props} />
}

function RadioGroupItem({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="radio-group-item"
      className={cn('outline-none', className)}
      {...props}
    />
  )
}

export { RadioGroup, RadioGroupItem }
