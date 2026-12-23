import { useEffect, useEffectEvent } from 'react'

/** The keys of Shuttle's own arrangement: its panes and the command palette. */
export const AGENTS_SHORTCUT = { key: 'a', shift: true } as const
export const ARTIFACTS_SHORTCUT = { key: 'b', shift: true } as const
export const EVENTS_SHORTCUT = { key: 'j' } as const
export const PALETTE_SHORTCUT = { key: 'k' } as const

export interface PaneShortcut {
  /** The letter pressed with ⌘ on a Mac and Ctrl elsewhere. */
  readonly key: string
  readonly shift?: boolean
  readonly run: () => void
}

function isMac(): boolean {
  return typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.userAgent)
}

/** How a shortcut reads in a tooltip, e.g. `⌘⇧B` or `Ctrl+Shift+B`. */
export function shortcutLabel(shortcut: Pick<PaneShortcut, 'key' | 'shift'>): string {
  const key = shortcut.key.toUpperCase()

  if (isMac()) {
    return `⌘${shortcut.shift === true ? '⇧' : ''}${key}`
  }

  return `Ctrl+${shortcut.shift === true ? 'Shift+' : ''}${key}`
}

/** Runs pane shortcuts from anywhere on the page. */
export function usePaneShortcuts(shortcuts: readonly PaneShortcut[]) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const mac = isMac()
    const chord = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey

    if (!chord || event.altKey) {
      return
    }

    // Off a Mac these are Ctrl chords, which inside a terminal belong to the shell.
    if (!mac && event.target instanceof Element && event.target.closest('.xterm')) {
      return
    }

    const key = event.key.toLowerCase()

    const match = shortcuts.find(
      (shortcut) => shortcut.key === key && Boolean(shortcut.shift) === event.shiftKey,
    )

    if (match) {
      event.preventDefault()
      match.run()
    }
  })

  useEffect(() => {
    window.addEventListener('keydown', onKeyDown, true)

    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
}
