/** Whole seconds as text for a person: 5400 is "1h30m", 90 is "1m30s", 0 is "0s". */
export function formatDuration(seconds) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60

  const parts = [
    hours > 0 ? `${hours}h` : '',
    minutes > 0 ? `${minutes}m` : '',
    rest > 0 ? `${rest}s` : '',
  ].join('')

  return parts === '' ? '0s' : parts
}

const DURATION = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/

/** Text such as "1d2h" or "1h30m" as whole seconds, or null when it is not a duration. */
export function parseDuration(text) {
  if (typeof text !== 'string' || text === '') {
    return null
  }

  const match = DURATION.exec(text)

  if (match === null) {
    return null
  }

  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0))

  return days * 86_400 + hours * 3600 + minutes * 60 + seconds
}
