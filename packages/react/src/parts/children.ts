import type { ReactNode } from 'react'

/** What a part draws inside itself: content, or a function of what the part knows. */
export type PartChildren<Value> = ReactNode | ((value: Value) => ReactNode)

/** The content given to a part, or the part's own where none was. */
export function drawChildren<Value>(
  children: PartChildren<Value>,
  value: Value,
  own: ReactNode,
): ReactNode {
  return isDrawn(children) ? children(value) : (children ?? own)
}

function isDrawn<Value>(children: PartChildren<Value>): children is (value: Value) => ReactNode {
  return typeof children === 'function'
}
