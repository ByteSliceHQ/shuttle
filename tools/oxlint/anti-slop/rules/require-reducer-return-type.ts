import { defineRule } from '@oxlint/plugins'

import { isStateMemberProperty, propertyName } from '../shared/state-members.ts'

/**
 * Require a written return type on a definition's `initialState`, `step` and `reduce`.
 *
 * TypeScript checks an object literal for keys its type lacks only where the literal meets a
 * written type. A reducer whose return type is inferred accepts `{ ...state, misspelt: 1 }`, keeps
 * the stray key in the state, and never changes the field it was meant for. Written on the
 * reducer, the state type catches the stray key at every `return`.
 */
export const requireReducerReturnTypeRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require an explicit return type on `initialState`, `step` and `reduce` members so a stray state key is a type error.',
    },
    messages: {
      missingReturnType:
        '`{{name}}` returns state without a written return type, so TypeScript accepts keys the state does not declare. Write the state type as its return type.',
    },
  },
  createOnce(context) {
    return {
      Property(node) {
        if (!isStateMemberProperty(node)) return

        const value = node.value
        if (value.type !== 'FunctionExpression' && value.type !== 'ArrowFunctionExpression') return
        if (value.returnType !== null && value.returnType !== undefined) return

        context.report({
          node: node.key,
          messageId: 'missingReturnType',
          data: { name: propertyName(node) ?? 'state member' },
        })
      },
    }
  },
})
