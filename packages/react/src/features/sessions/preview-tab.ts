import type { SessionTabSet } from '../workspace/workspace'
import { previewAddress, type PreviewTarget } from './session-progress'
import { tabTitleForKind, type TabStorage } from './session-tabs'

/**
 * The Browser tab the session's agents show their pages in. It has one id, so every browser
 * watching a session means the same tab by it and none opens a second.
 */
export const PREVIEW_TAB_ID = 'preview'

/** What the tabs do when an agent opens a page. */
export type FollowStep =
  | { readonly kind: 'show'; readonly tabId: string }
  | {
      readonly kind: 'retarget'
      readonly tabId: string
      readonly title: string
      readonly target: string
    }
  | {
      readonly kind: 'open'
      readonly tab: { readonly tabId: string; readonly title: string; readonly target: string }
    }

/**
 * Where a page an agent has just opened is shown: the browser tab already on it, else the
 * agents' own tab, else a browser tab with nothing in it, else a new tab. A tab the person took
 * somewhere themself is left where it is.
 */
export function followPreview(set: SessionTabSet, target: PreviewTarget): FollowStep {
  const address = previewAddress(target)
  const title = tabTitleForKind('browser', address)

  const browsers = set.order.flatMap((id) => {
    const tab = set.tabs[id]

    return tab?.kind === 'browser' ? [tab] : []
  })

  const there = browsers.find((tab) => tab.target === address)

  if (there !== undefined) {
    return { kind: 'show', tabId: there.tabId }
  }

  const free =
    browsers.find((tab) => tab.tabId === PREVIEW_TAB_ID) ??
    browsers.find((tab) => tab.target.trim() === '')

  return free === undefined
    ? { kind: 'open', tab: { tabId: PREVIEW_TAB_ID, title, target: address } }
    : { kind: 'retarget', tabId: free.tabId, title, target: address }
}

const FOLLOWED_KEY_PREFIX = 'shuttle.preview-followed:'

/** The last page opened by an agent that this browser has shown, by its `seq`; -1 for none. */
export function readFollowed(runId: string, storage?: TabStorage): number {
  try {
    const stored = (storage ?? localStorage).getItem(FOLLOWED_KEY_PREFIX + runId)
    const seq = stored === null ? Number.NaN : Number(stored)

    return Number.isFinite(seq) ? seq : -1
  } catch {
    return -1
  }
}

export function writeFollowed(runId: string, seq: number, storage?: TabStorage): void {
  try {
    const store = storage ?? localStorage

    store.setItem(FOLLOWED_KEY_PREFIX + runId, String(seq))
  } catch {
    // Private mode or quota: the page is then shown again on the next visit.
  }
}
