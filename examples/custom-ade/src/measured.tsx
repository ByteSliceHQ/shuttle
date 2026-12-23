import { Profiler, type ReactNode } from 'react'

export const profiling = new URLSearchParams(location.search).has('profile')

/**
 * `&profile` counts what React renders, for comparing a change: read `__shuttleProfile` once
 * `__shuttleReplay.position()` has passed its `duration`.
 */
const profile: Record<string, { commits: number; renderMs: number }> = {}

Object.assign(window, { __shuttleProfile: profile })

function onRender(id: string, _phase: string, actualDuration: number) {
  const entry = (profile[id] ??= { commits: 0, renderMs: 0 })

  entry.commits += 1
  entry.renderMs += actualDuration
}

/** Counts what one part renders, when the page is asked to. */
export function Measured({ id, children }: { id: string; children: ReactNode }) {
  return profiling ? (
    <Profiler id={id} onRender={onRender}>
      {children}
    </Profiler>
  ) : (
    children
  )
}
