import type { ComponentProps, ReactElement } from 'react'

import { mergeProps, useRender, type PartProps } from './part'

/**
 * How a whole widget takes what opens it: `className` is added to Shuttle's own button, and
 * `render` puts another in its place, which is given what the button does and none of its classes.
 */
export type TriggerProps = Pick<PartProps<'button'>, 'className' | 'render'>

/**
 * What opens a widget: `own`, Shuttle's button with the host's `className` already on it, or the
 * host's element.
 */
export function Trigger({
  own,
  render,
  className,
  ...props
}: TriggerProps & ComponentProps<'button'> & { own: ReactElement }) {
  return useRender({
    render: render ?? own,
    props: render === undefined ? props : mergeProps<'button'>(props, { className }),
  })
}
