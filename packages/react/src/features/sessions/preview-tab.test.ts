import { describe, expect, test } from 'bun:test'

import type { ArtifactTab, SessionTabSet } from '../workspace/workspace'
import { followPreview, PREVIEW_TAB_ID, readFollowed, writeFollowed } from './preview-tab'

function tabs(...given: { tabId: string; target: string; kind?: 'browser' | 'files' }[]) {
  const set: SessionTabSet = {
    order: given.map((tab) => tab.tabId),
    tabs: Object.fromEntries(
      given.map((tab): [string, ArtifactTab] => [
        tab.tabId,
        { kind: 'browser', title: 'Browser', openedAt: 1, ...tab },
      ]),
    ),
  }

  return set
}

const page = { file: 'shop/index.html' }

describe('followPreview', () => {
  test('opens the agents’ tab on the page when no browser is open', () => {
    expect(followPreview(tabs({ tabId: 'files', target: '', kind: 'files' }), page)).toEqual({
      kind: 'open',
      tab: { tabId: PREVIEW_TAB_ID, title: 'index.html', target: 'file:shop/index.html' },
    })
  })

  test('brings forward a browser already on the page', () => {
    expect(followPreview(tabs({ tabId: 'b1', target: 'file:shop/index.html' }), page)).toEqual({
      kind: 'show',
      tabId: 'b1',
    })
  })

  test('takes the agents’ own tab along, then an empty one, and leaves the person’s alone', () => {
    const own = { tabId: 'b1', target: '3000' }

    expect(
      followPreview(tabs(own, { tabId: PREVIEW_TAB_ID, target: 'file:shop/old.html' }), page),
    ).toMatchObject({ kind: 'retarget', tabId: PREVIEW_TAB_ID, target: 'file:shop/index.html' })

    expect(followPreview(tabs(own, { tabId: 'b2', target: '' }), page)).toMatchObject({
      kind: 'retarget',
      tabId: 'b2',
    })

    expect(followPreview(tabs(own), page)).toMatchObject({ kind: 'open' })
  })
})

test('a page is followed once in a browser, until an agent opens another', () => {
  const kept = new Map<string, string>()

  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  }

  expect(readFollowed('run_a', storage)).toBe(-1)
  writeFollowed('run_a', 0, storage)
  expect(readFollowed('run_a', storage)).toBe(0)
  expect(readFollowed('run_b', storage)).toBe(-1)
})
