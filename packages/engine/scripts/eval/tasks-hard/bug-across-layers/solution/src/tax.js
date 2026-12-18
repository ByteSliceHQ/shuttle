/** The tax on an amount of cents at a rate in basis points, to the nearest cent. */
export function taxOn(cents, basisPoints) {
  const exact = (cents * basisPoints) / 10_000

  // Halves away from zero: Math.round alone takes -16.5 to -16.
  return exact < 0 ? -Math.round(-exact) : Math.round(exact)
}
