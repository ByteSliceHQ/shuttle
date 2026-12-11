import { z } from 'zod'

import type { MentionReference } from './mentions/tokens'

/**
 * What was being written to each session when its page was left, kept in this browser so it is
 * there on the way back. Files being attached are not kept: they belong to the page that picked
 * them.
 */

const STORAGE_KEY = 'shuttle.composer-drafts'
/** Drafts kept, the most recently written first. Older ones are dropped. */
const LIMIT = 30

export interface ComposerDraft {
  readonly text: string
  /** The files and sessions picked after `@` that are still in the text. */
  readonly references: readonly MentionReference[]
}

const ReferenceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file'), path: z.string().min(1) }),
  z.object({
    kind: z.literal('session'),
    sessionId: z.string().min(1),
    title: z.string().min(1),
    label: z.string().optional(),
  }),
])

const DraftSchema = z.object({
  text: z.string(),
  // A reference that is not one is read as nothing, and the rest of the draft is kept.
  references: z.array(ReferenceSchema.nullable().catch(null)).default([]),
  at: z.number(),
})

type Stored = Readonly<Record<string, z.infer<typeof DraftSchema>>>

const EMPTY: ComposerDraft = { text: '', references: [] }

function referenceOf(reference: z.infer<typeof ReferenceSchema> | null): MentionReference[] {
  if (reference === null) {
    return []
  }

  if (reference.kind === 'file') {
    return [{ kind: 'file', path: reference.path }]
  }

  const session = { kind: reference.kind, sessionId: reference.sessionId, title: reference.title }

  return [reference.label === undefined ? session : { ...session, label: reference.label }]
}

/** The drafts in what storage holds. Anything that is not a draft is left out. */
export function draftsFrom(raw: string | null): Stored {
  if (raw === null) {
    return {}
  }

  try {
    const parsed: unknown = JSON.parse(raw)
    const entries = z.record(z.string(), z.unknown()).safeParse(parsed)

    if (!entries.success) {
      return {}
    }

    return Object.fromEntries(
      Object.entries(entries.data).flatMap(([runId, value]) => {
        const draft = DraftSchema.safeParse(value)

        return draft.success ? [[runId, draft.data]] : []
      }),
    )
  } catch {
    return {}
  }
}

/** A session's draft among the stored ones. Empty when it has none. */
export function draftOf(stored: Stored, runId: string): ComposerDraft {
  const draft = stored[runId]

  return draft === undefined
    ? EMPTY
    : { text: draft.text, references: draft.references.flatMap(referenceOf) }
}

/**
 * The stored drafts with one session's set: kept when there is something written, taken out
 * when the box is empty, and the oldest dropped past the limit.
 */
export function withDraft(
  stored: Stored,
  runId: string,
  draft: ComposerDraft,
  now: number,
): Stored {
  const entries = Object.entries(stored).filter(([id]) => id !== runId)

  if (draft.text.trim() !== '') {
    entries.push([runId, { text: draft.text, references: [...draft.references], at: now }])
  }

  return Object.fromEntries(
    entries.toSorted(([, left], [, right]) => right.at - left.at).slice(0, LIMIT),
  )
}

/** What was being written to a session when its page was last left. */
export function readDraft(runId: string): ComposerDraft {
  try {
    return draftOf(draftsFrom(localStorage.getItem(STORAGE_KEY)), runId)
  } catch {
    // No storage here, or none this page may use: there is no draft to bring back.
    return EMPTY
  }
}

/** Keeps what is being written to a session, or forgets it once the box is empty. */
export function writeDraft(runId: string, draft: ComposerDraft): void {
  try {
    const stored = draftsFrom(localStorage.getItem(STORAGE_KEY))

    // Nothing kept and nothing to keep: leave storage as it is.
    if (draft.text.trim() === '' && stored[runId] === undefined) {
      return
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(withDraft(stored, runId, draft, Date.now())))
  } catch {
    // Storage that is full or refused loses the draft, not the message being written.
  }
}
