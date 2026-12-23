import type { ReactNode } from 'react'

/** True when a value holds some text: it is neither missing nor the empty string. */
export function hasText(value: string | null | undefined): value is string {
  return value !== undefined && value !== null && value !== ''
}

/** True when a React node would draw something: it is not missing, null, a boolean or empty text. */
export function hasNode(node: ReactNode): boolean {
  return node !== undefined && node !== null && node !== true && node !== false && node !== ''
}

/** A line of markdown as plain words, for showing it on one line. */
function plainLine(line: string): string {
  return line
    .replace(/^[\s>#*-]+/, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The first line of a markdown text that says something, as plain words. */
export function firstLine(text: string): string {
  return plainLine(text.split('\n').find((line) => line.trim() !== '') ?? '')
}

/** The last line of a markdown text that says something, as plain words. */
export function latestLine(text: string): string {
  // From the end, as this is asked again for every word of a text that is being written.
  for (const line of text.split('\n').toReversed()) {
    const plain = plainLine(line)

    if (plain !== '') {
      return plain
    }
  }

  return ''
}
