/**
 * A price with a voucher taken off. A voucher is `{ code, expires }` and either `cents` or
 * `percent`. An expired one is an error.
 */
export function applyVoucher(cents, voucher, madeOn) {
  if (madeOn > voucher.expires) {
    throw new Error(`voucher ${voucher.code} has expired`)
  }

  if (voucher.percent !== undefined) {
    return cents - Math.round((cents * voucher.percent) / 100)
  }

  return Math.max(0, cents - voucher.cents)
}
