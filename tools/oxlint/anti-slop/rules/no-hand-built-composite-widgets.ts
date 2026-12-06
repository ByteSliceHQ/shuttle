import { defineRule } from '@oxlint/plugins'

/**
 * Roles that promise the keyboard a whole pattern: one tab stop, and arrow keys that move
 * inside it. Listboxes, comboboxes and grids make the same promise, but have no shared
 * component to send people to yet, so they are not listed.
 */
const COMPOSITE_ROLES = new Set([
  'menu',
  'menubar',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'radio',
  'radiogroup',
  'tab',
  'tablist',
  'tree',
  'treeitem',
])

/**
 * The roles an attribute's value can come to, where they can be read off the page: a string,
 * a template with nothing filled in, and either side of `a ? b : c`, `a && b`, `a || b` and
 * `a ?? b`. A role that comes from a name (`role={ROLE}`), a call or a spread is not followed.
 */
function rolesOf(node: unknown, depth = 0): string[] {
  if (depth > 8 || typeof node !== 'object' || node === null || !('type' in node)) return []

  switch (node.type) {
    case 'Literal':
      return 'value' in node && typeof node.value === 'string' ? [node.value] : []

    case 'TemplateLiteral': {
      if (!('quasis' in node) || !Array.isArray(node.quasis) || node.quasis.length !== 1) return []

      const cooked: unknown = node.quasis[0]?.value?.cooked

      return typeof cooked === 'string' ? [cooked] : []
    }

    case 'JSXExpressionContainer':
      return 'expression' in node ? rolesOf(node.expression, depth + 1) : []

    case 'ConditionalExpression':
      return [
        ...('consequent' in node ? rolesOf(node.consequent, depth + 1) : []),
        ...('alternate' in node ? rolesOf(node.alternate, depth + 1) : []),
      ]

    case 'LogicalExpression':
      return [
        ...('left' in node ? rolesOf(node.left, depth + 1) : []),
        ...('right' in node ? rolesOf(node.right, depth + 1) : []),
      ]

    default:
      return []
  }
}

/**
 * Ban writing a composite widget's role by hand. An element given `role="radio"` or `role="tab"`
 * looks right to a screen reader and takes clicks, but has none of the arrow-key and focus
 * behaviour the role stands for; the shared controls have it. The configuration turns this off
 * for the folder those controls live in.
 *
 * It reads what is written in the attribute (see `rolesOf`), so it is a guard against the easy
 * mistake, not proof that no such role is ever rendered.
 */
export const noHandBuiltCompositeWidgetsRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow composite widget roles written by hand; use the shared control, which handles the keyboard.',
    },
    messages: {
      handBuilt:
        '`role="{{role}}"` here is a hand-built widget with no arrow-key or focus handling. Use the shared control from `packages/react/src/components/ui` (`@shuttle/react/ui` in an app): RadioGroup or SegmentedControl, ToggleGroup, Tabs, DropdownMenu, Tree.',
    },
  },
  createOnce(context) {
    return {
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'role') return

        const role = rolesOf(node.value).find((value) => COMPOSITE_ROLES.has(value))

        if (role !== undefined) {
          context.report({ node, messageId: 'handBuilt', data: { role } })
        }
      },
    }
  },
})
