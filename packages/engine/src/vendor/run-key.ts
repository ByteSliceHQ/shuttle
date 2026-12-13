/** How every agent run key of a session starts: the session's id, made safe for a path. */
export function runKeyPrefix(runId: string): string {
  return `${runId.replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, 60)}_`
}

/** Whether `runKey` names a vendor run of the session `runId`. */
export function isSessionRunKey(runId: string, runKey: string): boolean {
  const prefix = runKeyPrefix(runId)

  return (
    runKey.startsWith(prefix) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      runKey.slice(prefix.length),
    )
  )
}

/**
 * The run key Shuttle's own agents ask the browser under. They run in the session's run, not in
 * the sandbox, so an answer under this key goes to the run and never to a vendor run directory.
 */
export function nativeRunKey(runId: string): string {
  return `${runKeyPrefix(runId)}native`
}

/** Whether `runKey` is the key Shuttle's own agents of the session `runId` ask under. */
export function isNativeRunKey(runId: string, runKey: string): boolean {
  return runKey === nativeRunKey(runId)
}
