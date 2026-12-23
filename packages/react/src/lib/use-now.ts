import { useEffect, useState } from 'react'

/**
 * Wall clock that re-renders on an interval, for relative timestamps. With `null` it stands
 * still, for something that no longer has a time to watch.
 */
export function useNow(intervalMs: number | null = 30_000): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (intervalMs === null) {
      return
    }

    const timer = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(timer)
  }, [intervalMs])

  return now
}
