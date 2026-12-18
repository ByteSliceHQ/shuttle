import type { ESTree } from '@oxlint/plugins'

/** The members of a thread or projection definition that produce its state. */
const STATE_MEMBERS = new Set(['initialState', 'step', 'reduce'])

/** The name of an object property, when it is written as a plain name or string. */
export function propertyName(property: ESTree.ObjectProperty): string | null {
  if (property.computed) return null
  if (property.key.type === 'Identifier') return property.key.name
  if (property.key.type === 'Literal' && typeof property.key.value === 'string') {
    return property.key.value
  }
  return null
}

/** Whether a property is a definition's `initialState`, `step` or `reduce`. */
export function isStateMemberProperty(property: ESTree.ObjectProperty): boolean {
  const name = propertyName(property)
  return name !== null && STATE_MEMBERS.has(name)
}

/**
 * Whether a function is a definition's `initialState`, `step` or `reduce`: its return type is the
 * state type the definition declares.
 */
export function isStateMemberFunction(
  fn: ESTree.ArrowFunctionExpression | ESTree.Function | null | undefined,
): boolean {
  const parent = fn?.parent
  return parent?.type === 'Property' && parent.value === fn && isStateMemberProperty(parent)
}
