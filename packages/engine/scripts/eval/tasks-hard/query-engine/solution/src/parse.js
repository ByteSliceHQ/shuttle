const KEYWORDS = new Set(
  `SELECT DISTINCT AS FROM INNER LEFT JOIN ON WHERE GROUP BY HAVING ORDER ASC DESC LIMIT OFFSET
  OR AND NOT IS NULL IN BETWEEN LIKE TRUE FALSE`.split(/\s+/),
)

const AGGREGATES = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'])

const TOKEN =
  /\s+|(?<number>\d+(?:\.\d+)?)(?!\w)|(?<string>'(?:[^']|'')*')|(?<word>[A-Za-z_]\w*)|(?<symbol><=|>=|<>|[-+*/(),.=<>])/y

const syntaxError = (what) => new Error(`syntax error at ${what}`)

function tokenize(sql) {
  const tokens = []
  const pattern = new RegExp(TOKEN)

  while (pattern.lastIndex < sql.length) {
    const at = pattern.lastIndex
    const match = pattern.exec(sql)

    if (match === null) {
      throw syntaxError(sql.slice(at, at + 10))
    }

    const { number, string, word, symbol } = match.groups

    if (number !== undefined) {
      tokens.push({ kind: 'literal', value: Number(number) })
    } else if (string !== undefined) {
      tokens.push({ kind: 'literal', value: string.slice(1, -1).replace(/''/g, "'") })
    } else if (word !== undefined) {
      const upper = word.toUpperCase()

      tokens.push(
        KEYWORDS.has(upper) ? { kind: 'keyword', text: upper } : { kind: 'name', text: word },
      )
    } else if (symbol !== undefined) {
      tokens.push({ kind: 'symbol', text: symbol })
    }
  }

  return tokens
}

const op = (name, ...args) => ({ kind: 'op', op: name, args })

/** A statement as data, or a syntax error. */
export function parse(sql) {
  const tokens = tokenize(sql)
  let at = 0

  const peek = (ahead = 0) => tokens[at + ahead] ?? { kind: 'end', text: 'the end' }

  const is = (text, ahead = 0) =>
    ['keyword', 'symbol'].includes(peek(ahead).kind) && peek(ahead).text === text

  function take(...texts) {
    const here = texts.every((text, ahead) => is(text, ahead))

    at += here ? texts.length : 0

    return here
  }

  const refuse = () => {
    throw syntaxError(String(peek().text ?? peek().value))
  }

  const expect = (...texts) => {
    if (!take(...texts)) {
      refuse()
    }
  }

  function name() {
    return peek().kind === 'name' ? tokens[at++].text : refuse()
  }

  function list(item) {
    const items = [item()]

    while (take(',')) {
      items.push(item())
    }

    return items
  }

  function leftToRight(next, symbols) {
    let node = next()

    for (;;) {
      const symbol = symbols.find((each) => take(each))

      if (symbol === undefined) {
        return node
      }

      node = op(symbol, node, next())
    }
  }

  function value() {
    if (take('(')) {
      const node = expression()

      expect(')')

      return node
    }

    if (take('-')) {
      return op('NEGATE', value())
    }

    if (peek().kind === 'literal') {
      return { kind: 'literal', value: tokens[at++].value }
    }

    for (const [word, constant] of [['TRUE', true], ['FALSE', false], ['NULL', null]]) {
      if (take(word)) {
        return { kind: 'literal', value: constant }
      }
    }

    const first = name()

    if (AGGREGATES.has(first.toUpperCase()) && take('(')) {
      const aggregate = first.toUpperCase()

      if (aggregate === 'COUNT' && take('*')) {
        expect(')')

        return { kind: 'aggregate', name: aggregate, args: [], distinct: false }
      }

      const distinct = aggregate === 'COUNT' && take('DISTINCT')
      const args = [expression()]

      expect(')')

      return { kind: 'aggregate', name: aggregate, args, distinct }
    }

    return take('.')
      ? { kind: 'column', table: first, name: name() }
      : { kind: 'column', table: null, name: first }
  }

  const product = () => leftToRight(value, ['*', '/'])
  const sum = () => leftToRight(product, ['+', '-'])

  function comparison() {
    const left = sum()

    if (take('IS', 'NOT', 'NULL')) {
      return op('NOT', op('IS NULL', left))
    }

    if (take('IS', 'NULL')) {
      return op('IS NULL', left)
    }

    const symbol = ['=', '<>', '<=', '>=', '<', '>'].find((each) => take(each))

    if (symbol !== undefined) {
      return op(symbol, left, sum())
    }

    const turned = take('NOT')
    const maybe = (node) => (turned ? op('NOT', node) : node)

    if (take('IN')) {
      expect('(')

      const items = list(expression)

      expect(')')

      return maybe(op('IN', left, ...items))
    }

    if (take('BETWEEN')) {
      const low = sum()

      expect('AND')

      return maybe(op('BETWEEN', left, low, sum()))
    }

    if (take('LIKE')) {
      return maybe(op('LIKE', left, sum()))
    }

    return turned ? refuse() : left
  }

  const negation = () => (take('NOT') ? op('NOT', negation()) : comparison())
  const conjunction = () => leftToRight(negation, ['AND'])

  function expression() {
    return leftToRight(conjunction, ['OR'])
  }

  function source() {
    const table = name()

    return { table, alias: peek().kind === 'name' ? name() : table }
  }

  function whole() {
    const token = peek()

    return token.kind === 'literal' && Number.isInteger(token.value)
      ? tokens[at++].value
      : refuse()
  }

  expect('SELECT')

  const distinct = take('DISTINCT')

  const select = take('*')
    ? null
    : list(() => ({ node: expression(), name: take('AS') ? name() : null }))

  expect('FROM')

  const sources = [source()]

  for (;;) {
    const outer = take('LEFT', 'JOIN')

    if (!outer && !take('INNER', 'JOIN') && !take('JOIN')) {
      break
    }

    const joined = source()

    expect('ON')
    sources.push({ ...joined, outer, on: expression() })
  }

  const where = take('WHERE') ? expression() : null
  const groupBy = take('GROUP', 'BY') ? list(expression) : []
  const having = take('HAVING') ? expression() : null

  const orderBy = take('ORDER', 'BY')
    ? list(() => {
        const node = expression()
        const descending = take('DESC')

        if (!descending) {
          take('ASC')
        }

        return { node, descending }
      })
    : []

  const limit = take('LIMIT') ? whole() : null
  const offset = limit !== null && take('OFFSET') ? whole() : 0

  if (peek().kind !== 'end') {
    refuse()
  }

  return { distinct, select, sources, where, groupBy, having, orderBy, limit, offset }
}
