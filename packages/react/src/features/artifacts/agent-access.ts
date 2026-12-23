import { useSyncExternalStore } from 'react'

const agentsKey = 'shuttle.quilt.agents'

/** What was chosen on this page. It stands where the browser would not keep the choice. */
let chosen: boolean | null = null
const listeners = new Set<() => void>()

function read(): boolean {
  if (chosen !== null) {
    return chosen
  }

  try {
    return localStorage.getItem(agentsKey) !== 'off'
  } catch {
    return true
  }
}

function subscribe(listener: () => void) {
  // The choice may be made in another window, and that one is then the latest.
  const onStorage = (event: StorageEvent) => {
    if (event.key === agentsKey) {
      chosen = null
      listener()
    }
  }

  listeners.add(listener)
  window.addEventListener('storage', onStorage)

  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** Whether agents may inspect previews. A person turns it off for every preview at once. */
export function useAgentsAllowed(): boolean {
  return useSyncExternalStore(subscribe, read, () => true)
}

export function allowAgents(allowed: boolean): void {
  chosen = allowed

  try {
    localStorage.setItem(agentsKey, allowed ? 'on' : 'off')
  } catch {
    // Private mode: the choice lasts as long as the tab.
  }

  for (const listener of listeners) {
    listener()
  }
}
