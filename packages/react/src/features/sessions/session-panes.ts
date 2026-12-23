import { useCallback, useEffect, useState } from 'react'

const AGENTS_OPEN_KEY = 'shuttle.agents-open'
const EVENTS_OPEN_KEY = 'shuttle.events-open'
const ARTIFACTS_OPEN_PREFIX = 'shuttle.artifacts-open:'

function readFlag(storage: () => Storage, key: string): boolean | null {
  try {
    const stored = storage().getItem(key)

    return stored === '1' ? true : stored === '0' ? false : null
  } catch {
    return null
  }
}

function writeFlag(storage: () => Storage, key: string, value: boolean) {
  try {
    storage().setItem(key, value ? '1' : '0')
  } catch {
    // Private mode or a full quota: the pane still opens, it just isn't remembered.
  }
}

/** An open/closed preference that holds across sessions and reloads. */
function useStoredFlag(key: string, fallback: boolean): [boolean, (next: boolean) => void] {
  const [value, setValue] = useState(() => readFlag(() => localStorage, key) ?? fallback)

  useEffect(() => {
    writeFlag(() => localStorage, key, value)
  }, [key, value])

  return [value, setValue]
}

/** Whether the agents pane is open. Closed until the reader asks for it. */
export function useAgentsOpen() {
  return useStoredFlag(AGENTS_OPEN_KEY, false)
}

/** Whether the event history drawer is open. Closed until the reader asks for it. */
export function useEventsOpen() {
  return useStoredFlag(EVENTS_OPEN_KEY, false)
}

/**
 * Whether the reader opened or closed this session's artifacts pane themself. `null` until they
 * do, and the pane then follows whether the session has anything open in it.
 */
export function useArtifactsChoice(runId: string): [boolean | null, (next: boolean) => void] {
  const key = `${ARTIFACTS_OPEN_PREFIX}${runId}`
  const [choice, setChoice] = useState(() => readFlag(() => sessionStorage, key))

  const choose = useCallback(
    (next: boolean) => {
      setChoice(next)
      writeFlag(() => sessionStorage, key, next)
    },
    [key],
  )

  return [choice, choose]
}
