/**
 * Build `timeout … bash -lc <script>` argv without re-quoting the script.
 *
 * The script must stay a real argv element (real newlines intact). Embedding it
 * via `JSON.stringify` into `bash -lc "..."` turns `\n` into a literal
 * backslash-n, so `rm a\ncat b` collapses to `rm ancat b` and deletes `b`.
 */
export function timedBashArgv(command: string, timeoutSeconds: number): string[] {
  const seconds = Math.max(1, Math.floor(timeoutSeconds))
  return ['timeout', '-k', '5', String(seconds), 'bash', '-lc', command]
}

/** Where `stoppableBashArgv` keeps what it needs to stop the command called `execId`. */
function processFile(execId: string): string {
  return `/tmp/.shuttle-exec-${encodeURIComponent(execId)}`
}

/**
 * `timedBashArgv`, for a command that `stopArgv` can stop by its `execId`.
 *
 * Not every provider says which process a command became, and none has the same call to end one,
 * so the command notes it itself. `timeout` leads a process group of its own, and is the parent of
 * the shell that writes its id down. That shell outlives the signal that ends the command, for as
 * long as it takes to remove the note. The signal comes twice, since `timeout` passes on the one it
 * gets, so removing the note ignores it. One that comes before the command has started ends the
 * shell there, and the command never runs.
 */
export function stoppableBashArgv(
  execId: string,
  command: string,
  timeoutSeconds: number,
): string[] {
  return [
    ...timedBashArgv('', timeoutSeconds).slice(0, 4),
    'bash',
    '-c',
    [
      'done_with_note() { trap "" TERM; rm -f -- "$note"; }',
      'note=$1; trap done_with_note EXIT; trap "done_with_note; exit 143" TERM',
      'echo "$PPID" > "$note"; bash -lc "$2"',
    ].join('\n'),
    'bash',
    processFile(execId),
    command,
  ]
}

/** What `stopArgv` exits with when it found nothing to stop. */
export const NOTHING_TO_STOP = 3

/**
 * Stops the command called `execId`, and everything it started that is still in its group:
 * stopping only `timeout` would leave the rest running, holding the command's output open. A
 * command that was only just sent may not be running yet, so it is waited for, for five seconds.
 * `kill` is run through bash because the sandbox image has no `kill` program, only the shell's.
 * It is never given a number that is not one process of its own: `-1` is every process there is, 0
 * is the caller's own group, and a shell whose parent has gone notes 1.
 */
export function stopArgv(execId: string): string[] {
  return [
    'bash',
    '-c',
    [
      'for _ in {1..50}; do read -r pid 2>/dev/null < "$1" && break; sleep 0.1; done',
      `[ "$pid" -gt 1 ] 2>/dev/null || exit ${String(NOTHING_TO_STOP)}`,
      'kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null ||',
      `  exit ${String(NOTHING_TO_STOP)}`,
    ].join('\n'),
    'bash',
    processFile(execId),
  ]
}

/** POSIX single-quote a value for interpolation into a bash script. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}
