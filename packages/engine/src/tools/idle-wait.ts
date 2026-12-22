/** The longest a command may do nothing but wait, such as for a server it just started. */
const LONGEST_IDLE_WAIT_S = 10

const UNIT_SECONDS = new Map([
  ['s', 1],
  ['m', 60],
  ['h', 3600],
  ['d', 86_400],
])

const SLEEP = /^sleep((?:\s+\d+(?:\.\d+)?[smhd]?)+)$/

/** Prints words and nothing else: no substitution, pipe, redirect or background job. */
const SAYS_ONLY = /^(?:echo|printf|true|:)(?:\s[^$`|<>&]*)?$/

function sleptSeconds(durations: string): number {
  return durations
    .trim()
    .split(/\s+/)
    .reduce(
      (total, duration) =>
        total + Number.parseFloat(duration) * (UNIT_SECONDS.get(duration.slice(-1)) ?? 1),
      0,
    )
}

/**
 * Why a shell command is refused for only waiting, or null when it may run. An agent that sleeps
 * holds its turn open, and a message sent to it, such as a helper's report, is not read until
 * the command ends. A command that also looks at something is never refused.
 */
export function idleWaitRefusal(command: string): string | null {
  let seconds = 0

  for (const part of command.split(/;|&&|\n/)) {
    const step = part.trim()
    const slept = SLEEP.exec(step)?.[1]

    if (slept !== undefined) {
      seconds += sleptSeconds(slept)
    } else if (step !== '' && !SAYS_ONLY.test(step)) {
      return null
    }
  }

  return seconds > LONGEST_IDLE_WAIT_S
    ? 'Not run: this command only waits, and no message reaches you while it does. To wait for a helper or a person, end your turn: the report or the message wakes you. To wait for something in the sandbox, run a command that checks for it and stops as soon as it is there.'
    : null
}
