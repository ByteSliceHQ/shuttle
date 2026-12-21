export const isTrue = (value) => value === true

export function aggregatesIn(node) {
  return node.kind === 'aggregate' || (node.args ?? []).some(aggregatesIn)
}

const known =
  (work) =>
  (...values) =>
    values.includes(null) ? null : work(...values)

const not = known((value) => !value)
const equal = known((a, b) => a === b)

const and = (a, b) => (a === false || b === false ? false : a === null || b === null ? null : true)
const or = (a, b) => (a === true || b === true ? true : a === null || b === null ? null : false)

function like(text, pattern) {
  const source = pattern
    .replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')
    .replace(/%/g, '[^]*')
    .replace(/_/g, '[^]')

  return new RegExp(`^${source}$`).test(text)
}

const OPERATORS = {
  OR: or,
  AND: and,
  NOT: not,
  '=': equal,
  '<>': known((a, b) => a !== b),
  '<': known((a, b) => a < b),
  '<=': known((a, b) => a <= b),
  '>': known((a, b) => a > b),
  '>=': known((a, b) => a >= b),
  '+': known((a, b) => a + b),
  '-': known((a, b) => a - b),
  '*': known((a, b) => a * b),
  '/': known((a, b) => (b === 0 ? null : a / b)),
  NEGATE: known((a) => 0 - a),
  'IS NULL': (a) => a === null,
  IN: (a, ...list) => list.map((each) => equal(a, each)).reduce(or),
  BETWEEN: (a, low, high) => and(OPERATORS['>='](a, low), OPERATORS['<='](a, high)),
  LIKE: known(like),
}

function aggregate({ name, args, distinct }, rows) {
  if (args.length === 0) {
    return rows.length
  }

  const all = rows.map((row) => valueOf(args[0], { row })).filter((value) => value !== null)
  const values = distinct ? [...new Set(all)] : all

  if (name === 'COUNT') {
    return values.length
  }

  if (values.length === 0) {
    return null
  }

  const sum = () => values.reduce((total, value) => total + value, 0)

  return {
    SUM: sum,
    AVG: () => sum() / values.length,
    MIN: () => values.reduce((a, b) => (b < a ? b : a)),
    MAX: () => values.reduce((a, b) => (b > a ? b : a)),
  }[name]()
}

/** An expression's value for a row, or for a group: its rows and the first of them. */
export function valueOf(node, at) {
  if (node.kind === 'literal') {
    return node.value
  }

  if (node.kind === 'column') {
    return at.row?.[node.table][node.name] ?? null
  }

  if (node.kind === 'aggregate') {
    return aggregate(node, at.rows)
  }

  return OPERATORS[node.op](...node.args.map((arg) => valueOf(arg, at)))
}
