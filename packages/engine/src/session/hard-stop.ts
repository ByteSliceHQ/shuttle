/**
 * Whether a message is an unambiguous stop command ("stop", "cancel that", "abort now!"). Such a
 * message stops the work at once instead of reaching the lead as words for it to read. Anything
 * longer ("stop using tailwind") is a message like any other.
 */
export function isHardStop(text: string): boolean {
  return /^(stop|cancel|abort|halt)(\s+(it|that|this|now|please|everything|all|the\s+workers?|workers?))*\s*[.!]*$/i.test(
    text.trim(),
  )
}
