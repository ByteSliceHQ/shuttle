/** How every vendor run key of a session starts: the session's id, made safe for a path. */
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
