import { RadioGroup as RadioGroupPrimitive, ToggleGroup as ToggleGroupPrimitive } from 'radix-ui'
import { createContext, useContext, type ComponentProps } from 'react'

import { cn } from '../../lib/cn'

/**
 * When moving to a choice picks it. `automatic` is how radios behave: the arrow keys move and
 * pick at once. `manual` only moves, and Space or Enter picks; it is for a group whose change
 * is saved or acted on as it is made, so that walking the choices changes nothing.
 */
type Activation = 'automatic' | 'manual'

const ActivationContext = createContext<Activation>('automatic')

/**
 * One choice out of a few that stays on screen: a `radiogroup` with one tab stop, where the
 * arrow keys move to the next choice. The items carry no look of their own; style the chosen
 * one with `aria-checked:`. For a compact switch use `SegmentedControl`.
 */
function RadioGroup({
  activation = 'automatic',
  value,
  onValueChange,
  ...props
}: Omit<ComponentProps<'div'>, 'defaultValue' | 'dir' | 'onChange'> & {
  activation?: Activation
  /** The chosen item's value, or `''` while nothing is chosen. */
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  /** Which arrow keys move: all four unless one direction is given. */
  orientation?: 'horizontal' | 'vertical'
}) {
  return (
    <ActivationContext value={activation}>
      {activation === 'manual' ? (
        // Radix's radio group picks whatever an arrow key lands on. Its toggle group has the
        // same items and the same roving focus without that, so it stands in.
        <ToggleGroupPrimitive.Root
          data-slot="radio-group"
          type="single"
          role="radiogroup"
          value={value}
          onValueChange={(next) => {
            // A toggle group turns the chosen item off when it is pressed again; a radio stays.
            if (next !== '') {
              onValueChange(next)
            }
          }}
          {...props}
        />
      ) : (
        <RadioGroupPrimitive.Root
          data-slot="radio-group"
          value={value}
          onValueChange={onValueChange}
          {...props}
        />
      )}
    </ActivationContext>
  )
}

function RadioGroupItem({
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'value'> & { value: string }) {
  const Item =
    useContext(ActivationContext) === 'manual'
      ? ToggleGroupPrimitive.Item
      : RadioGroupPrimitive.Item

  return <Item data-slot="radio-group-item" className={cn('outline-none', className)} {...props} />
}

export { RadioGroup, RadioGroupItem }
