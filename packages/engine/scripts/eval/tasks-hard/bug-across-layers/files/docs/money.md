# Money

- Money is whole cents everywhere in the code. Data files hold prices as text (`"18.35"`); they
  are turned into cents once, when the file is read.
- Tax rates are basis points: 825 is 8.25%.
- Tax is worked out for each invoice line on its own and rounded to the nearest cent. Halves
  round away from zero, so the tax on a credit is exactly the negative of the tax on the charge
  it reverses.
- An invoice's totals are the sums of its lines'.
- A statement's totals are the sums of its invoices' totals, and its tax by rate is the tax of
  its lines at that rate, added up. A customer can lay a statement beside their invoices and
  every figure agrees.
