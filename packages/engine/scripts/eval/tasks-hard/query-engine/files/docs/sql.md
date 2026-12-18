# The query engine

```js
import { query } from './src/query.js'

query("SELECT name FROM rooms WHERE beds >= 2 ORDER BY name", {
  rooms: {
    columns: ['id', 'name', 'beds'],
    rows: [
      { id: 1, name: 'Garden', beds: 2 },
      { id: 2, name: 'Attic', beds: 1 },
    ],
  },
})
// [{ name: 'Garden' }]
```

`query(sql, tables)` answers with a list of plain objects, one per row, and changes nothing it was
given. A table has `columns`, in order, and `rows`. A value is a number, a string, true, false or
null. A field a row leaves out is null.

## The statement

```text
SELECT [DISTINCT] * | expression [AS name], ...
FROM table [alias]
  [[INNER] JOIN table [alias] ON expression]...
  [LEFT JOIN table [alias] ON expression]...
[WHERE expression]
[GROUP BY expression, ...]
[HAVING expression]
[ORDER BY expression [ASC | DESC], ...]
[LIMIT n [OFFSET n]]
```

Joins of both kinds can be mixed, in any order. `n` is a whole number. Keywords can be in any case.
Names of tables, columns and aliases are letters, digits and `_`, do not start with a digit, and
must match exactly. Space and new lines between words mean nothing. The clauses take effect in this order: FROM and
the joins, WHERE, GROUP BY, HAVING, SELECT, DISTINCT, ORDER BY, OFFSET, LIMIT.

A column selected as it is gets its own name, without its table's. Any other expression must have
`AS`. `*` is every column of every table, in order; where two tables have a column of the same
name the first one is kept. `*` is always alone in the list.

## Expressions

Loosest first:

1. `OR`
2. `AND`
3. `NOT`
4. `=` `<>` `<` `<=` `>` `>=`, `IS [NOT] NULL`, `[NOT] IN (a, b, ...)`, `[NOT] BETWEEN a AND b`,
   `[NOT] LIKE pattern`. These do not chain: `a = b = c` is an error.
5. `+` `-`
6. `*` `/`
7. `-` in front of a value

Operators of the same level group from the left. Parentheses group as usual. Literals are numbers
(`12`, `0.5`), strings (`'it''s'` is *it's*), `TRUE`, `FALSE` and `NULL`. A column is `name` or
`table.name`, where the table goes by its alias if it has one, and then only by that, so a table can
be joined to itself under two aliases. `BETWEEN` has both ends in it.
Dividing by zero gives NULL. You may take it that the two sides of an operator have types that go
together; strings are ordered as JavaScript orders them.

`LIKE` matches the whole string and minds the case. `%` is any run of characters, an empty one and
new lines included, and `_` is exactly one character. Everything else stands for itself.

## NULL

NULL is not known. Arithmetic, a comparison or `LIKE` with a NULL gives NULL. `NOT` of
NULL is NULL. `AND` is false if either side is false, whatever the other is, and otherwise NULL if
either side is NULL. `OR` is true if either side is true, and otherwise NULL if either is NULL.
`a IN (...)` is the same as `a = first OR a = second OR ...`, and `NOT IN` is `NOT` of that.
`a BETWEEN b AND c` is the same as `a >= b AND a <= c`, so it can be false with a NULL in it. Only
`IS NULL` and `IS NOT NULL` always answer true or false.

`WHERE`, `HAVING` and `ON` keep a row only when the expression is true.

## Joins

`JOIN` keeps the pairs for which `ON` is true. `LEFT JOIN` also keeps each row from the left that
found no partner, once, with null for every column of the table on the right. Rows come out in the
order of the left table, and for each of those in the order of the right one.

## Groups

`COUNT(*)` counts rows. `COUNT(x)`, `SUM(x)`, `AVG(x)`, `MIN(x)` and `MAX(x)` leave out rows where
`x` is NULL, and `COUNT(DISTINCT x)` counts different values that are not NULL. With nothing to go
on, the counts are 0 and the others are NULL. They can be used in SELECT, HAVING and ORDER BY, and
inside other expressions (`SUM(x) / COUNT(*)`), but not inside one another.

Rows with equal values for everything in `GROUP BY` are one group, and NULLs count as equal there.
Groups come out in the order their first rows did. A query that uses an aggregate or `HAVING` with
no `GROUP BY` has all its rows as one group, even when there are none. With `GROUP BY` and no rows
there are no groups.

In a query with groups, a column outside an aggregate must be in an expression that is in
`GROUP BY`. `room` and `bookings.room` are the same column, if that is the one `room` means.

## Order

`ORDER BY` can use the names given in SELECT as well as columns; where a name is both, it is the
one in SELECT. NULLs come last, for `ASC` and for `DESC` alike. False is before true. Rows that
are equal stay in the order they were in. With `DISTINCT`, which counts NULLs as equal and keeps
the first of each, `ORDER BY` can use only what was selected.

## Errors

Each of these throws an `Error`, whether or not there are any rows. The message is as given here.

| What                                                       | Message                     |
| ---------------------------------------------------------- | --------------------------- |
| A table that is not in `tables`                            | `unknown table rooms`       |
| Two tables in one query that go by the same name           | `table r is there twice`    |
| A column that no table in the query has                    | `unknown column colour`     |
| A column by its name alone that two of the tables have     | `ambiguous column id`       |
| A column that should have been in `GROUP BY` and is not    | `column name is not grouped` |
| An aggregate in WHERE, ON, GROUP BY or another aggregate   | `SUM is not allowed here`   |
| An expression in SELECT that needs `AS` and has none       | `an expression needs a name` |
| Anything that cannot be read as a statement                | begins with `syntax error`  |

A message names a column as it was written, `r.colour` with its table if it had one, and an
aggregate in capitals. A name given in SELECT is not a column: it can be used in `ORDER BY` only.
