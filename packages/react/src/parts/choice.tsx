import { ToggleGroup } from 'radix-ui'
import type { ComponentProps } from 'react'

import { mergeProps, useRender, type PartProps } from './part'

type ChoicesProps = {
  /** Whether any number may be chosen, or one at most. */
  readonly multiple?: boolean
  readonly picked: readonly string[]
  readonly onPick: (picked: readonly string[]) => void
  readonly host: PartProps<'div'>
}

/**
 * A few choices that stay on screen, as a part: one tab stop, where the arrow keys move and Space
 * or Enter chooses. Pressing a chosen one gives it up. `host` is what the host gave the part.
 */
export function Choices({ multiple = false, picked, onPick, host }: ChoicesProps) {
  const box = <ChoicesBox host={host} />

  return multiple ? (
    <ToggleGroup.Root asChild type="multiple" value={[...picked]} onValueChange={onPick}>
      {box}
    </ToggleGroup.Root>
  ) : (
    <ToggleGroup.Root
      asChild
      type="single"
      value={picked[0] ?? ''}
      onValueChange={(value) => onPick(value === '' ? [] : [value])}
    >
      {box}
    </ToggleGroup.Root>
  )
}

/**
 * What the group and each choice are drawn with. The keyboard's props arrive here and not on the
 * element, so that the host's handlers run before them and can stop them, as in every part.
 */
function ChoicesBox({
  host: { render, ...host },
  style: _outline,
  ref,
  ...keyboard
}: ComponentProps<'div'> & Pick<ChoicesProps, 'host'>) {
  return useRender({
    defaultTagName: 'div',
    render,
    ref,
    props: mergeProps<'div'>(keyboard, host),
  })
}

type ChoiceState = { readonly picked: boolean }

type ChoiceProps = {
  readonly value: string
  readonly picked: boolean
  readonly host: PartProps<'button', ChoiceState>
}

export function Choice({ value, picked, host }: ChoiceProps) {
  return (
    <ToggleGroup.Item asChild value={value} disabled={host.disabled}>
      <ChoiceButton picked={picked} host={host} />
    </ToggleGroup.Item>
  )
}

function ChoiceButton({
  host: { render, ...host },
  picked,
  ref,
  ...keyboard
}: ComponentProps<'button'> & Pick<ChoiceProps, 'host' | 'picked'>) {
  return useRender<ChoiceState, HTMLButtonElement>({
    defaultTagName: 'button',
    render,
    ref,
    state: { picked },
    props: mergeProps<'button'>(keyboard, host),
  })
}
