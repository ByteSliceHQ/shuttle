import { describe, expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { RadioGroup, RadioGroupItem } from './radio-group'
import { SegmentedControl } from './segmented-control'
import { Tabs, TabsList, TabsTrigger } from './tabs'
import { ToggleGroup, ToggleGroupItem } from './toggle-group'

// These read the controls as they first draw. What the keys do is Radix's, and needs a
// browser to try; what is checked here is that each control says what it is.

/** The opening tags of the elements with `role`, in order. */
function withRole(html: string, role: string): string[] {
  return html.match(new RegExp(`<[a-z]+[^>]*role="${role}"[^>]*>`, 'g')) ?? []
}

function attribute(tag: string, name: string): string | null {
  return new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? null
}

const noop = () => {}

const drawRadios = (activation: 'automatic' | 'manual') =>
  renderToStaticMarkup(
    <RadioGroup activation={activation} aria-label="Visibility" value="b" onValueChange={noop}>
      <RadioGroupItem value="a">A</RadioGroupItem>
      <RadioGroupItem value="b">B</RadioGroupItem>
      <RadioGroupItem value="c" disabled>
        C
      </RadioGroupItem>
    </RadioGroup>,
  )

describe('RadioGroup', () => {
  test.each(['automatic', 'manual'] as const)('%s: a radiogroup of radios', (activation) => {
    const html = drawRadios(activation)
    const [group] = withRole(html, 'radiogroup')

    expect(attribute(group ?? '', 'aria-label')).toBe('Visibility')

    expect(withRole(html, 'radio').map((radio) => attribute(radio, 'aria-checked'))).toEqual([
      'false',
      'true',
      'false',
    ])
  })

  test.each(['automatic', 'manual'] as const)('%s: a disabled choice is disabled', (activation) => {
    const radios = withRole(drawRadios(activation), 'radio')

    expect(radios.map((radio) => radio.includes(' disabled=""'))).toEqual([false, false, true])
  })

  test('manual is not announced as a row of toggles', () => {
    const html = drawRadios('manual')

    expect(withRole(html, 'group')).toEqual([])

    expect(html).not.toContain('aria-pressed')
  })
})

describe('SegmentedControl', () => {
  const options = [
    { value: 'all', label: 'All' },
    { value: 'changed', label: 'Changed', count: 2 },
  ]

  test('is a labelled radiogroup with the chosen option checked', () => {
    const html = renderToStaticMarkup(
      <SegmentedControl label="Files to show" value="changed" onChange={noop} options={options} />,
    )

    expect(attribute(withRole(html, 'radiogroup')[0] ?? '', 'aria-label')).toBe('Files to show')

    expect(withRole(html, 'radio').map((radio) => attribute(radio, 'aria-checked'))).toEqual([
      'false',
      'true',
    ])

    expect(html).toContain('Changed')

    expect(html).toContain('>2<')
  })

  test('checks nothing while no option is chosen', () => {
    const html = renderToStaticMarkup(
      <SegmentedControl label="Open as" value={null} onChange={noop} options={options} />,
    )

    expect(withRole(html, 'radio').map((radio) => attribute(radio, 'aria-checked'))).toEqual([
      'false',
      'false',
    ])
  })
})

describe('ToggleGroup', () => {
  test('single: one of the items is on, as a radio that can be turned off', () => {
    const html = renderToStaticMarkup(
      <ToggleGroup type="single" aria-label="Filter" value="b" onValueChange={noop}>
        <ToggleGroupItem value="a">A</ToggleGroupItem>
        <ToggleGroupItem value="b">B</ToggleGroupItem>
      </ToggleGroup>,
    )

    expect(attribute(withRole(html, 'radiogroup')[0] ?? '', 'aria-label')).toBe('Filter')

    expect(withRole(html, 'radio').map((item) => attribute(item, 'data-state'))).toEqual([
      'off',
      'on',
    ])
  })

  test('multiple: each item is a toggle of its own', () => {
    const html = renderToStaticMarkup(
      <ToggleGroup type="multiple" aria-label="Columns" value={['a', 'c']} onValueChange={noop}>
        <ToggleGroupItem value="a">A</ToggleGroupItem>
        <ToggleGroupItem value="b">B</ToggleGroupItem>
        <ToggleGroupItem value="c">C</ToggleGroupItem>
      </ToggleGroup>,
    )

    const pressed = [...html.matchAll(/aria-pressed="(true|false)"/g)].map((match) => match[1])

    expect(pressed).toEqual(['true', 'false', 'true'])

    expect(withRole(html, 'radio')).toEqual([])
  })
})

const drawTabs = (closable: boolean) =>
  renderToStaticMarkup(
    <Tabs variant="plain" value="b" onValueChange={noop}>
      <TabsList variant="plain">
        <TabsTrigger variant="plain" value="a" onClose={closable ? noop : undefined}>
          A
        </TabsTrigger>
        <TabsTrigger variant="plain" value="b" onClose={closable ? noop : undefined}>
          B
        </TabsTrigger>
      </TabsList>
    </Tabs>,
  )

describe('Tabs', () => {
  test('a tablist of tabs with the one in front selected', () => {
    const html = drawTabs(false)

    expect(withRole(html, 'tablist')).toHaveLength(1)

    expect(withRole(html, 'tab').map((tab) => attribute(tab, 'aria-selected'))).toEqual([
      'false',
      'true',
    ])
  })

  test('a tab that can be closed says which key closes it', () => {
    expect(
      withRole(drawTabs(true), 'tab').map((tab) => attribute(tab, 'aria-keyshortcuts')),
    ).toEqual(['Delete', 'Delete'])

    expect(drawTabs(false)).not.toContain('aria-keyshortcuts')
  })
})
