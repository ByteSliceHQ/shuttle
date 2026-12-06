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
 *
 * It reads a role written as a plain string and nothing else. One that comes from a condition,
 * a name, a call or a spread gets past it, a limit accepted to keep the rule simple: it is a
 * guard against the easy mistake, not proof that no such role is ever rendered.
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
        '`role="{{role}}"` here is a hand-built widget with no arrow-key or focus handling. Use the shared control from `packages/react/src/components/ui` (`@shuttle/react/ui` in an app): RadioGroup or SegmentedControl for one choice that stays on screen (RadioGroup with activation="manual" when the change is saved as it is made), ToggleGroup for a filter that can be turned off, Tabs (variant="plain" for a strip that draws itself), DropdownMenu for a choice that acts when picked, Tree for rows that open and close. If none fits, add the control there first.',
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
