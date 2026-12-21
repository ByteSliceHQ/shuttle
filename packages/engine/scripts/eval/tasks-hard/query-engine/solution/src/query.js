import { aggregatesIn, isTrue, valueOf } from './evaluate.js'
import { parse } from './parse.js'

/** The tables of a statement, and what a column written in it stands for. */
function scopeOf(sources, tables) {
  const scope = []

  for (const { table, alias } of sources) {
    if (!Object.hasOwn(tables, table)) {
      throw new Error(`unknown table ${table}`)
    }

    if (scope.some((each) => each.alias === alias)) {
      throw new Error(`table ${alias} is there twice`)
    }

    scope.push({ alias, columns: tables[table].columns, rows: tables[table].rows })
  }

  return scope
}

function findColumn(scope, node) {
  const written = node.table === null ? node.name : `${node.table}.${node.name}`

  const found = scope.filter(
    (each) =>
      (node.table === null || node.table === each.alias) && each.columns.includes(node.name),
  )

  if (found.length === 0) {
    throw new Error(`unknown column ${written}`)
  }

  if (found.length > 1) {
    throw new Error(`ambiguous column ${written}`)
  }

  return { kind: 'column', table: found[0].alias, name: node.name, written }
}

/** A copy of an expression with every column found. `names` are the ones given in SELECT. */
function resolve(node, scope, { aggregates, names = new Map() }) {
  if (node.kind === 'column') {
    return node.table === null && names.has(node.name)
      ? names.get(node.name)
      : findColumn(scope, node)
  }

  if (node.kind === 'aggregate') {
    if (!aggregates) {
      throw new Error(`${node.name} is not allowed here`)
    }

    return { ...node, args: node.args.map((arg) => resolve(arg, scope, { aggregates: false })) }
  }

  return node.args === undefined
    ? node
    : { ...node, args: node.args.map((arg) => resolve(arg, scope, { aggregates, names })) }
}

/** The same for two expressions that mean the same, however their columns were written. */
function keyOf(node) {
  return JSON.stringify(node, (key, value) => (key === 'written' ? undefined : value))
}

function mustBeGrouped(node, grouped) {
  if (grouped.has(keyOf(node)) || node.kind === 'aggregate') {
    return
  }

  if (node.kind === 'column') {
    throw new Error(`column ${node.written} is not grouped`)
  }

  for (const arg of node.args ?? []) {
    mustBeGrouped(arg, grouped)
  }
}

function join(left, source, on, outer) {
  return left.flatMap((row) => {
    const pairs = source.rows
      .map((right) => ({ ...row, [source.alias]: right }))
      .filter((pair) => isTrue(valueOf(on, { row: pair })))

    return pairs.length === 0 && outer ? [{ ...row, [source.alias]: {} }] : pairs
  })
}

function groupsOf(rows, by) {
  if (by.length === 0) {
    return [{ row: rows[0] ?? null, rows }]
  }

  const groups = new Map()

  for (const row of rows) {
    const key = JSON.stringify(by.map((node) => valueOf(node, { row })))

    if (!groups.has(key)) {
      groups.set(key, { row, rows: [] })
    }

    groups.get(key).rows.push(row)
  }

  return [...groups.values()]
}

function compare(a, b) {
  return a === b ? 0 : a < b ? -1 : 1
}

function ordering(order) {
  return (left, right) => {
    for (const [at, { descending }] of order.entries()) {
      const a = left.keys[at]
      const b = right.keys[at]

      if (a === null || b === null) {
        if (a !== b) {
          return a === null ? 1 : -1
        }
      } else if (compare(a, b) !== 0) {
        return descending ? -compare(a, b) : compare(a, b)
      }
    }

    return 0
  }
}

/** The rows a SELECT statement answers with. See docs/sql.md. */
export function query(sql, tables) {
  const statement = parse(sql)
  const scope = scopeOf(statement.sources, tables)
  const plain = { aggregates: false }

  const joins = statement.sources.slice(1).map((source, at) => ({
    ...source,
    on: resolve(source.on, scope.slice(0, at + 2), plain),
  }))

  const where = statement.where === null ? null : resolve(statement.where, scope, plain)
  const by = statement.groupBy.map((node) => resolve(node, scope, plain))

  const selected =
    statement.select === null
      ? [...new Set(scope.flatMap((each) => each.columns))].map((name) => {
          const table = scope.find((each) => each.columns.includes(name)).alias

          return { name, node: { kind: 'column', table, name, written: name } }
        })
      : statement.select.map(({ node, name }) => {
          if (name === null && node.kind !== 'column') {
            throw new Error('an expression needs a name')
          }

          return { name: name ?? node.name, node: resolve(node, scope, { aggregates: true }) }
        })

  const names = new Map(selected.map(({ name, node }) => [name, node]))
  const having =
    statement.having === null ? null : resolve(statement.having, scope, { aggregates: true })

  const order = statement.orderBy.map(({ node, descending }) => ({
    node: resolve(node, scope, { aggregates: true, names }),
    descending,
  }))

  const outputs = [
    ...selected.map(({ node }) => node),
    ...(having === null ? [] : [having]),
    ...order.map(({ node }) => node),
  ]

  const grouped = by.length > 0 || having !== null || outputs.some(aggregatesIn)

  if (grouped) {
    const keys = new Set(by.map(keyOf))

    for (const node of outputs) {
      mustBeGrouped(node, keys)
    }
  }

  const [first, ...others] = scope
  let rows = first.rows.map((row) => ({ [first.alias]: row }))

  for (const [at, source] of others.entries()) {
    rows = join(rows, source, joins[at].on, joins[at].outer)
  }

  rows = where === null ? rows : rows.filter((row) => isTrue(valueOf(where, { row })))

  let found = grouped ? groupsOf(rows, by) : rows.map((row) => ({ row, rows: [] }))

  found = having === null ? found : found.filter((each) => isTrue(valueOf(having, each)))

  let results = found.map((each) => ({
    output: Object.fromEntries(selected.map(({ name, node }) => [name, valueOf(node, each)])),
    keys: order.map(({ node }) => valueOf(node, each)),
  }))

  if (statement.distinct) {
    const seen = new Set()

    results = results.filter(({ output }) => {
      const key = JSON.stringify(Object.values(output))

      return seen.has(key) ? false : seen.add(key)
    })
  }

  const start = statement.offset

  return results
    .sort(ordering(order))
    .slice(start, statement.limit === null ? undefined : start + statement.limit)
    .map(({ output }) => output)
}
