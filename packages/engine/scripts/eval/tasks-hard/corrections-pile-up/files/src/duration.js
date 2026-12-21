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
