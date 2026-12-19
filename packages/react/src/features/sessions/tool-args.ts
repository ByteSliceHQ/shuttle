import { z } from 'zod'

import type { JsonValue } from '@swirls/looms/core'

/** A field a tool may take, read only when the model wrote it as text. */
const text = z.string().optional().catch(undefined)

/**
 * The arguments the session shows of a tool call. A model writes them, and no catalog declares
 * them, so each is read only when it is text.
 */
const ShownToolArgs = z.object({
  path: text,
  file_path: text,
  filePath: text,
  command: text,
  pattern: text,
  text,
  goal: text,
  task: text,
})

export type ShownToolArgs = z.infer<typeof ShownToolArgs>

/** A tool call's arguments, read for what the session shows of them. */
export function shownToolArgs(args: JsonValue): ShownToolArgs {
  return ShownToolArgs.safeParse(args).data ?? {}
}

/** The file a tool call names, under any of the names tools give it. */
export function toolPathOf(args: JsonValue): string | undefined {
  const shown = shownToolArgs(args)

  return shown.path ?? shown.file_path ?? shown.filePath
}
