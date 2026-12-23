import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import type { ElementType } from 'react'

/**
 * How every unstyled part takes its props, which is how Base UI's do: the props of the element it
 * draws, and `render` to draw another in its place. `render` is an element (`<MyButton />`), which is
 * given the part's props, or a function of those props and the part's state. The state is also on the
 * element as `data-` attributes, for a stylesheet: `data-[dropping]:border-ring`.
 *
 * A handler given to a part runs before the part's own, which leaves alone an event it prevented
 * (`event.preventBaseUIHandler()`).
 */
export type PartProps<Tag extends ElementType, State = object> = ReturnType<
  // The element's props, with `preventBaseUIHandler` on the events its handlers are given.
  typeof mergeProps<Tag>
> &
  Pick<useRender.ComponentProps<Tag, State>, 'render'>

export { mergeProps, useRender }
