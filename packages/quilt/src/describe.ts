import type { ElementInfo } from './index'
import { hideHost, lineLimit, redact } from './shared'

/** Content a person types, whose text never leaves the page. */
const privateContent =
  'textarea, [contenteditable]:not([contenteditable="false"]), [data-quilt-private]'

const shownAttributes = [
  'type',
  'name',
  'href',
  'src',
  'alt',
  'for',
  'disabled',
  'checked',
  'hidden',
  'tabindex',
  'placeholder',
  'aria-label',
  'aria-expanded',
  'aria-selected',
  'aria-pressed',
  'aria-disabled',
  'aria-invalid',
  'aria-hidden',
  'data-state',
]

/** Attributes dev tooling leaves to say where an element came from. */
const sourceAttributes = [
  'data-source',
  'data-loc',
  'data-inspector-relative-path',
  'data-sentry-source-file',
  'data-source-file',
]

const componentAttributes = ['data-component', 'data-sentry-component', 'data-component-name']

function scrub(value: string, limit = lineLimit) {
  return redact(hideHost(value, location.host), limit)
}

function orNone(value: string): string | undefined {
  return value === '' ? undefined : value
}

/**
 * What React, Vue and Svelte leave on DOM nodes in development, as far as Quilt reads it. Nothing
 * promises these shapes, so every value is checked before it is used.
 */
interface Internals {
  readonly displayName?: Field
  readonly name?: Field
  readonly render?: Field
  readonly type?: Field
  readonly return?: Field
  readonly _debugSource?: Field
  readonly fileName?: Field
  readonly lineNumber?: Field
  readonly __vueParentComponent?: Field
  readonly parent?: Field
  readonly __name?: Field
  readonly __file?: Field
  readonly __svelte_meta?: Field
  readonly loc?: Field
  readonly file?: Field
  readonly line?: Field
}

type Field = Internals | string | number | boolean | null | undefined

function isInternals(value: Field): value is Internals {
  return typeof value === 'object' && value !== null
}

/** Whether something a framework left on an element can be read as `Internals`. */
function isLeftByFramework(value: unknown): value is Internals {
  return (typeof value === 'object' || typeof value === 'function') && value !== null
}

/** A property a framework left on the element, read without trusting its shape. */
function expando(element: Element, named: (key: string) => boolean): Field {
  const found: unknown = Object.entries(element).find(([key]) => named(key))?.[1]

  return isLeftByFramework(found) ? found : undefined
}

function isText(value: Field): value is string {
  return typeof value === 'string' && value !== ''
}

function isNumber(value: Field): value is number {
  return typeof value === 'number'
}

function field(value: Field, key: keyof Internals): Field {
  return isInternals(value) ? value[key] : undefined
}

/** A short CSS selector: an id or test id where there is one, else a path of tags. */
export function selectorOf(element: Element): string {
  if (element.closest('[data-quilt-private]') !== null) {
    return '[data-quilt-private]'
  }

  const parts: string[] = []
  let node: Element | null = element

  while (node !== null && parts.length < 6) {
    if (node.id !== '') {
      parts.unshift('#' + CSS.escape(node.id))
      break
    }

    const testId = node.getAttribute('data-testid')

    if (testId !== null && testId !== '') {
      parts.unshift('[data-testid="' + CSS.escape(testId) + '"]')
      break
    }

    const parent: Element | null = node.parentElement
    const tag = node.localName
    const siblings = Array.from(parent?.children ?? []).filter((child) => child.localName === tag)

    parts.unshift(
      siblings.length > 1 ? tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')' : tag,
    )

    node = parent
  }

  return scrub(parts.join(' > '))
}

function componentName(type: Field): string | undefined {
  const named = (value: Field) => {
    const name = field(value, 'displayName') ?? field(value, 'name')
    return isText(name) && /^[A-Z]/.test(name) ? name : undefined
  }

  // Plain components, then `forwardRef` and `memo` wrappers.
  return named(type) ?? named(field(type, 'render')) ?? named(field(type, 'type'))
}

interface Origin {
  readonly component?: string
  readonly source?: string
}

/**
 * The components around an element and where it is in the source, from what frameworks leave on
 * the DOM in development: React's fiber, Vue's component instance, Svelte's location, or
 * attributes from dev tooling. Production builds leave none, and both are then absent.
 */
function origin(element: Element): Origin {
  const names: string[] = []
  let source: string | undefined

  let fiber = expando(element, (key) => key.startsWith('__reactFiber$'))

  for (let depth = 0; fiber !== undefined && fiber !== null && depth < 60; depth += 1) {
    const name = componentName(field(fiber, 'type'))

    if (name !== undefined && names.at(-1) !== name) {
      names.push(name)
    }

    // React 18 and earlier record the JSX location in development.
    const debug = field(fiber, '_debugSource')
    const file = field(debug, 'fileName')
    const line = field(debug, 'lineNumber')

    if (source === undefined && isText(file)) {
      source = file + (isNumber(line) ? ':' + line : '')
    }

    if (names.length >= 4) {
      break
    }

    fiber = field(fiber, 'return')
  }

  let vue = expando(element, (key) => key === '__vueParentComponent')

  while (names.length < 4 && vue !== undefined && vue !== null) {
    const type = field(vue, 'type')
    const name = field(type, '__name') ?? field(type, 'name')

    if (isText(name)) {
      names.push(name)
    }

    const file = field(type, '__file')

    if (source === undefined && isText(file)) {
      source = file
    }

    vue = field(vue, 'parent')
  }

  const svelte = field(
    expando(element, (key) => key === '__svelte_meta'),
    'loc',
  )

  const svelteFile = field(svelte, 'file')

  if (source === undefined && isText(svelteFile)) {
    const line = field(svelte, 'line')
    source = svelteFile + (isNumber(line) ? ':' + line : '')
  }

  // Attributes from dev tooling, on the element or the nearest ancestor that has one.
  for (const name of sourceAttributes) {
    const holder = element.closest('[' + name + ']')
    const value = holder?.getAttribute(name)

    if (source === undefined && isText(value)) {
      const line = holder?.getAttribute('data-inspector-line')
      source = value + (isText(line) ? ':' + line : '')
    }
  }

  for (const name of componentAttributes) {
    const value = element.closest('[' + name + ']')?.getAttribute(name)

    if (names.length === 0 && isText(value)) {
      names.push(value)
    }
  }

  return {
    component: names.length === 0 ? undefined : scrub(names.join(' < ')),
    // The page runs in the agent's sandbox, so a path here is one the agent can open.
    source: source === undefined ? undefined : scrub(source),
  }
}

function textOf(element: Element): string {
  if (element.closest(privateContent) !== null) {
    return ''
  }

  const label = element.getAttribute('aria-label') ?? element.getAttribute('alt')

  if (label !== null) {
    return label
  }

  // Input values are never part of the text. Typed content inside the element is left out.
  if (element.querySelector(privateContent) === null && element instanceof HTMLElement) {
    return element.innerText
  }

  const copy = element.cloneNode(true)

  if (copy instanceof Element) {
    for (const hidden of copy.querySelectorAll(privateContent)) {
      hidden.remove()
    }
  }

  return copy.textContent ?? ''
}

function attributesOf(element: Element): string {
  return shownAttributes
    .flatMap((name) => {
      const value = element.getAttribute(name)

      if (value === null || element.closest('[data-quilt-private]') !== null) {
        return []
      }

      return [value === '' ? name : name + '=' + value.slice(0, 80)]
    })
    .join(' ')
}

/** Computed values worth saying, as `name: value`, leaving out the usual defaults. */
function styleOf(style: CSSStyleDeclaration): string {
  const parts: string[] = [style.display]

  const add = (name: string, value: string, unless: readonly string[] = []) => {
    if (value !== '' && !unless.includes(value)) {
      parts.push(name + ': ' + value)
    }
  }

  add('position', style.position, ['static'])
  add('z-index', style.zIndex, ['auto'])

  if (style.display.includes('flex')) {
    add('flex', style.flexDirection + ' ' + style.flexWrap, ['row nowrap'])
    add('justify', style.justifyContent, ['normal', 'flex-start'])
    add('align', style.alignItems, ['normal', 'stretch'])
  }

  if (style.display.includes('grid')) {
    add('columns', style.gridTemplateColumns.slice(0, 80), ['none'])
  }

  add('gap', style.gap, ['normal', '0px', 'normal normal'])
  add('flex-item', style.flex, ['0 1 auto'])
  add('max-width', style.maxWidth, ['none'])
  add('min-width', style.minWidth, ['auto', '0px'])
  add('margin', style.margin, ['0px'])
  add('padding', style.padding, ['0px'])
  add('overflow', style.overflow, ['visible', 'visible visible'])

  add(
    'font',
    `${style.fontSize}/${style.lineHeight} ${style.fontWeight} ${style.fontFamily.split(',')[0] ?? ''}`,
  )

  add('color', style.color)
  add('background', style.backgroundColor, ['rgba(0, 0, 0, 0)'])

  if (style.borderTopWidth !== '0px' && style.borderTopStyle !== 'none') {
    add('border', `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`)
  }

  add('radius', style.borderRadius, ['0px'])
  add('shadow', style.boxShadow.slice(0, 80), ['none'])
  add('opacity', style.opacity, ['1'])
  add('text-align', style.textAlign, ['start'])
  add('white-space', style.whiteSpace, ['normal'])

  return parts.join('; ')
}

function parentOf(element: Element): string | undefined {
  const parent = element.parentElement

  if (parent === null) {
    return undefined
  }

  const style = getComputedStyle(parent)
  const parts = [style.display]

  if (style.display.includes('flex')) {
    parts.push(style.flexDirection, 'justify ' + style.justifyContent, 'align ' + style.alignItems)
  }

  if (style.display.includes('grid')) {
    parts.push('columns ' + style.gridTemplateColumns.slice(0, 80))
  }

  if (style.gap !== 'normal' && style.gap !== '0px') {
    parts.push('gap ' + style.gap)
  }

  return selectorOf(parent).split(' > ').at(-1) + ': ' + parts.join(' ')
}

/** What an agent needs to find an element in the source and change how it looks. */
export function describe(element: Element): ElementInfo {
  const rect = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  const role = element.getAttribute('role')
  const classes = element.getAttribute('class')

  return {
    selector: selectorOf(element),
    tag: element.localName.slice(0, 60),
    role: role === null ? undefined : scrub(role),
    ...origin(element),
    classes: classes === null || classes.trim() === '' ? undefined : scrub(classes, 300),
    attributes: orNone(scrub(attributesOf(element))),
    text: orNone(scrub(textOf(element), 300)),
    box: [
      Math.round(rect.x + scrollX),
      Math.round(rect.y + scrollY),
      Math.max(0, Math.round(rect.width)),
      Math.max(0, Math.round(rect.height)),
    ],
    style: scrub(styleOf(style)),
    parent: parentOf(element),
    visible:
      rect.width > 0 &&
      rect.height > 0 &&
      style.visibility !== 'hidden' &&
      style.display !== 'none' &&
      style.opacity !== '0',
  }
}
