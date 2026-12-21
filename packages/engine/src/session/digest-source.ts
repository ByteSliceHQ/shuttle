import { z } from 'zod'

/**
 * What a session's digest is made from, when another session's message points at it: the last
 * few things people asked of it after its goal, and the last few things its agents said. Read by
 * the session's own Durable Object, so only these few lines leave it and not the whole transcript.
 */

/** Longest each message is kept, in characters. */
export const ASKED_CHARS = 600
export const REPLY_CHARS = 1_200
/** How many of the latest messages of each are kept. */
export const ASKED = 3
export const REPLIES = 2

export interface DigestSource {
  /** The latest messages people sent after the goal, oldest first. */
  readonly asked: readonly string[]
  /** The latest agent messages that say something, oldest first. */
  readonly replies: readonly string[]
}

const TranscriptProjection = z.object({
  value: z
    .object({ messages: z.array(z.object({ role: z.string(), text: z.string() })) })
    .nullish(),
})

/** Reads the digest's source from the session's `transcript` projection. */
export async function readDigestSource(transcript: () => Promise<Response>): Promise<DigestSource> {
  const body = await transcript()
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null)

  // Turns that only called tools leave empty messages; they say nothing to quote.
  const messages = (TranscriptProjection.safeParse(body).data?.value?.messages ?? []).filter(
    (message) => message.text.trim() !== '',
  )

  const latest = (role: string, count: number, chars: number) =>
    messages
      .filter((message) => message.role === role)
      .slice(-count)
      .map((message) => clip(message.text, chars))

  return {
    // The goal is not one of them: the digest names it already.
    asked: latest('user', ASKED, ASKED_CHARS),
    replies: latest('assistant', REPLIES, REPLY_CHARS),
  }
}

export function clip(text: string, chars: number): string {
  return text.length > chars ? `${text.slice(0, chars)}…` : text
}
