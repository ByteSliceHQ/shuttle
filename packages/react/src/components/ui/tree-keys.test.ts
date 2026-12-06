import { describe, expect, test } from 'bun:test'

import { treeStep, type TreeRow } from './tree-keys'

/**
 * notes/        0  open
 *   deep/       1  closed
 *   a.md        2
 * empty/        3  open, with nothing in it
 * src/          4  open
 *   x.ts        5
 * hello.txt     6
 */
const rows: readonly TreeRow[] = [
  { level: 1, expanded: true },
  { level: 2, expanded: false },
  { level: 2, expanded: undefined },
  { level: 1, expanded: true },
  { level: 1, expanded: true },
  { level: 2, expanded: undefined },
  { level: 1, expanded: undefined },
]

describe('treeStep', () => {
  test('Down and Up walk the rows on screen and stop at the ends', () => {
    expect(treeStep('ArrowDown', rows, 0)).toEqual({ focus: 1 })
    expect(treeStep('ArrowDown', rows, 2)).toEqual({ focus: 3 })
    expect(treeStep('ArrowDown', rows, 6)).toEqual({})
    expect(treeStep('ArrowUp', rows, 3)).toEqual({ focus: 2 })
    expect(treeStep('ArrowUp', rows, 0)).toEqual({})
  })

  test('Home and End go to the first and last row', () => {
    expect(treeStep('Home', rows, 5)).toEqual({ focus: 0 })
    expect(treeStep('End', rows, 1)).toEqual({ focus: 6 })
  })

  test('Right opens a closed folder, then steps into an open one', () => {
    expect(treeStep('ArrowRight', rows, 1)).toEqual({ toggle: true })
    expect(treeStep('ArrowRight', rows, 0)).toEqual({ focus: 1 })
    expect(treeStep('ArrowRight', rows, 4)).toEqual({ focus: 5 })
  })

  test('Right stays put on a file and on an open folder with nothing in it', () => {
    expect(treeStep('ArrowRight', rows, 2)).toEqual({})
    expect(treeStep('ArrowRight', rows, 3)).toEqual({})
  })

  test('Left closes an open folder', () => {
    expect(treeStep('ArrowLeft', rows, 0)).toEqual({ toggle: true })
    expect(treeStep('ArrowLeft', rows, 4)).toEqual({ toggle: true })
  })

  test('Left steps out of a file or a closed folder to the folder it is in', () => {
    expect(treeStep('ArrowLeft', rows, 2)).toEqual({ focus: 0 })
    expect(treeStep('ArrowLeft', rows, 1)).toEqual({ focus: 0 })
    expect(treeStep('ArrowLeft', rows, 5)).toEqual({ focus: 4 })
  })

  test('Left stays put on a row at the top that is not an open folder', () => {
    expect(treeStep('ArrowLeft', rows, 6)).toEqual({})
  })

  test('other keys, and a row that is not there, are left alone', () => {
    expect(treeStep('Enter', rows, 0)).toBeNull()
    expect(treeStep(' ', rows, 0)).toBeNull()
    expect(treeStep('a', rows, 0)).toBeNull()
    expect(treeStep('ArrowDown', rows, -1)).toBeNull()
    expect(treeStep('ArrowDown', [], 0)).toBeNull()
  })
})
