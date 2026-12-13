import { z } from 'zod'

import {
  describeElement,
  formatClick,
  formatLog,
  formatMarks,
  formatNotes,
  formatPage,
  formatRequest,
  importantLog,
  isFailed,
  location,
  pick,
  untrusted,
  type Where,
} from './format'
import type { Annotation, QuiltConnection } from './index'

const match = z.string().max(200)

/**
 * What a coding agent may ask of the page a person has open, from a summary down to one element.
 * Every answer is short by default and says how to ask for more.
 */
export const browserQuerySchema = z.discriminatedUnion('what', [
  z.object({ what: z.literal('summary') }),
  z.object({
    what: z.literal('console'),
    level: z.enum(['error', 'warn', 'all']).optional(),
    match: match.optional(),
    limit: z.int().min(1).max(60).optional(),
  }),
  z.object({
    what: z.literal('network'),
    failed: z.boolean().optional(),
    slowerThan: z.int().min(0).max(600_000).optional(),
    match: match.optional(),
    limit: z.int().min(1).max(60).optional(),
  }),
  z.object({
    what: z.literal('element'),
    selector: z.string().min(1).max(400),
    limit: z.int().min(1).max(10).optional(),
  }),
  z.object({ what: z.literal('screenshot'), selector: z.string().min(1).max(400).optional() }),
  z.object({ what: z.literal('marks') }),
])

export type BrowserQuery = z.infer<typeof browserQuerySchema>
/** A question as an agent may write it, before defaults are filled in. */
export type BrowserQueryInput = z.input<typeof browserQuerySchema>

/** The port an agent named, when it named one. Read beside the query. */
export const browserTargetSchema = z.object({ port: z.int().min(1).max(65_535).optional() })

export interface BrowserAnswer {
  readonly text: string
  readonly image?: Blob
  /** True when the page could not answer: `text` says why. */
  readonly failed?: boolean
}

/** The most an answer says. A query with a smaller `limit` or a `match` narrows it. */
export const answerLimit = 16_000

function fit(lines: readonly string[]): string {
  const text = lines.join('\n')

  return text.length <= answerLimit
    ? text
    : text.slice(0, answerLimit) + '\n… cut: narrow the query with match or limit'
}

function contains(text: string, needle: string | undefined): boolean {
  return needle === undefined || text.toLowerCase().includes(needle.toLowerCase())
}

/**
 * Answers an agent's query from the page on the other end of `connection`. `marks` are the
 * person's current marks and notes, which live with the host rather than the page.
 */
export async function answerBrowserQuery(
  connection: QuiltConnection,
  query: BrowserQuery,
  marks: readonly Annotation[],
  where: Where,
): Promise<BrowserAnswer> {
  try {
    return await answer(connection, query, marks, where)
  } catch (cause) {
    return {
      text: 'The page could not answer: ' + (cause instanceof Error ? cause.message : 'unknown'),
      failed: true,
    }
  }
}

async function answer(
  connection: QuiltConnection,
  query: BrowserQuery,
  marks: readonly Annotation[],
  where: Where,
): Promise<BrowserAnswer> {
  switch (query.what) {
    case 'summary': {
      const report = await connection.report()
      const { totals } = report
      const lastError = report.console.findLast((entry) => entry.level === 'error')
      const lastFailure = report.network.findLast(isFailed)

      return {
        text: fit([
          untrusted,
          formatPage(report.page, where),
          `console: ${totals.errors} errors, ${totals.warnings} warnings, ${totals.logs} other` +
            (lastError === undefined ? '' : ` · latest error ${formatLog(lastError, where)}`),
          `network: ${totals.requests} requests, ${totals.failedRequests} failed · ${totals.resources} resources, ${totals.failedResources} failed` +
            (lastFailure === undefined
              ? ''
              : ` · latest failure ${formatRequest(lastFailure, where)}`),
          `marks: ${marks.length}` + (marks.length === 0 ? '' : ' (ask for "marks")'),
          ...(report.clicks.length === 0
            ? []
            : [
                'recent clicks: ' +
                  report.clicks
                    .slice(-5)
                    .map((entry) => formatClick(entry, where))
                    .join(', '),
              ]),
        ]),
      }
    }

    case 'console': {
      const report = await connection.report()
      const level = query.level ?? 'all'

      const entries = report.console.filter(
        (entry) =>
          (level === 'all' ||
            entry.level === 'error' ||
            (level === 'warn' && entry.level === 'warn')) &&
          contains(entry.text, query.match),
      )

      const shown = pick(entries, query.limit ?? 20, importantLog)

      return {
        text: fit([
          untrusted,
          `console on ${location(report.page.path, where)}: ${shown.length} of ${entries.length} kept entries (repeats folded into ×n)`,
          ...shown.map((entry) => formatLog(entry, where)),
        ]),
      }
    }

    case 'network': {
      const report = await connection.report()

      const entries = report.network.filter(
        (entry) =>
          (query.failed !== true || isFailed(entry)) &&
          entry.ms >= (query.slowerThan ?? 0) &&
          contains(entry.url, query.match),
      )

      const shown = pick(entries, query.limit ?? 20, isFailed)

      return {
        text: fit([
          untrusted,
          `network on ${location(report.page.path, where)}: ${shown.length} of ${entries.length} kept entries. Resources appear only when they failed or were slow. No headers or bodies are recorded.`,
          ...shown.map((entry) => formatRequest(entry, where)),
        ]),
      }
    }

    case 'element': {
      const { total, elements } = await connection.elements(query.selector, query.limit ?? 3)

      return {
        text: fit(
          total === 0
            ? [`No element matches ${query.selector}.`]
            : [
                untrusted,
                `${elements.length} of ${total} elements matching ${query.selector}. box is [x, y, width, height] in CSS pixels from the top left of the page.`,
                ...elements.map((element) => JSON.stringify(describeElement(element, where))),
              ],
        ),
      }
    }

    case 'screenshot': {
      const { image, region, scale } = await connection.capture({
        selector: query.selector,
        scale: 1,
      })

      return {
        image,
        text: `Screenshot of ${query.selector ?? 'the viewport'}: the page area at ${region[0]},${region[1]}, ${region[2]}×${region[3]} CSS pixels, at ${scale} image pixels per CSS pixel. Numbered marks are the person's.`,
      }
    }

    case 'marks': {
      return {
        text:
          marks.length === 0
            ? 'The person has not marked anything on this page.'
            : fit([
                'The person marked these elements. Their notes:',
                ...formatNotes(marks),
                untrusted,
                ...formatMarks(marks, where),
              ]),
      }
    }

    default: {
      const exhaustive: never = query
      return exhaustive
    }
  }
}
