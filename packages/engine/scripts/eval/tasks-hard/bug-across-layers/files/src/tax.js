/** The tax on an amount of cents at a rate in basis points, to the nearest cent. */
export function taxOn(cents, basisPoints) {
  return Math.round((cents * basisPoints) / 10_000)
}
