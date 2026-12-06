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
 * Ban writing a composite widget's role by hand. An element given `role="radio"` or `role="tab"`
 * looks right to a screen reader and takes clicks, but has none of the arrow-key and focus
 * behaviour the role stands for; the shared controls have it. The configuration turns this off
 * for the folder those controls live in.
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

        const value =
          node.value?.type === 'JSXExpressionContainer' ? node.value.expression : node.value

        if (value?.type !== 'Literal' || typeof value.value !== 'string') return

        if (COMPOSITE_ROLES.has(value.value)) {
          context.report({ node, messageId: 'handBuilt', data: { role: value.value } })
        }
      },
    }
  },
})
