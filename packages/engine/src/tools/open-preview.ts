import { z } from 'zod'

import { shellQuote } from '@shuttle/sandbox/exec-argv'

/** The name of the tool, for Shuttle's own agents and for a vendor agent alike. */
export const OPEN_PREVIEW_TOOL = 'open_preview'

/**
 * What `open_preview` takes, as one flat object: model providers refuse a tool whose input is a
 * union at the top. {@link previewRefusal} says what is wrong with one that names both a port and
 * a file, or neither.
 */
export const OpenPreviewInput = z.object({
  port: z
    .int()
    .min(1)
    .max(65_535)
    .optional()
    .describe('The port a server you started is listening on in the sandbox.'),
  path: z
    .string()
    .max(1_000)
    .optional()
    .describe('With port: the page to open on it, such as "/settings". Defaults to "/".'),
  file: z
    .string()
    .min(1)
    .max(1_000)
    .optional()
    .describe(
      'Instead of a port: an HTML file in the worktree that needs no server, such as "mockup.html".',
    ),
})

export type OpenPreviewInput = z.infer<typeof OpenPreviewInput>

export const OPEN_PREVIEW_DESCRIPTION = [
  'Open a page for the people in the session to look at, beside the conversation: a server you started, by its port, or an HTML file in the worktree that needs no server.',
  'Call it once the page is worth looking at: after the dev server is listening, or after you wrote the file. Give either port (with path for a page other than the root) or file, not both.',
  'It checks that the server answers or the file exists before it opens anything, and says so when not. Call it again after the page changes in a way worth a second look.',
].join(' ')

/** The instruction that tells an agent the tool is there and when to reach for it. */
export const OPEN_PREVIEW_INSTRUCTIONS = `When there is something for the user to look at in a browser, call ${OPEN_PREVIEW_TOOL} to open it for them beside the conversation: a server you started, by its port, once it is listening, or an HTML file in the worktree that needs no server. Do not tell the user to open a port themselves.`

/** Why an input cannot be opened as it is written, or null when it can be checked. */
export function previewRefusal(input: OpenPreviewInput): string | null {
  if (input.port === undefined && input.file === undefined) {
    return 'Give a port a server is listening on, or an HTML file in the worktree.'
  }

  if (input.port !== undefined && input.file !== undefined) {
    return 'Give a port or a file, not both.'
  }

  if (input.file !== undefined && input.path !== undefined) {
    return 'path goes with port. A file is opened as it is.'
  }

  if (input.file !== undefined && !/\.html?$/i.test(input.file)) {
    return 'Only an HTML file (.html or .htm) can be opened as a page. Serve anything else from a port.'
  }

  if (input.path !== undefined && !input.path.startsWith('/')) {
    return 'path starts with "/", such as "/settings".'
  }

  return null
}

/**
 * A shell command that succeeds when something answers HTTP on `port` inside the sandbox, on
 * either loopback address: any status counts, since a server that answers 404 is still there.
 */
export function portCheckCommand(port: number, path: string | undefined): string {
  const page = path ?? '/'

  const probe = (host: string) =>
    `curl -s -g -o /dev/null -m 5 ${shellQuote(`http://${host}:${port}${page}`)}`

  return `${probe('127.0.0.1')} || ${probe('[::1]')}`
}
