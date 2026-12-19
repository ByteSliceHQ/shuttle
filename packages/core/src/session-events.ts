import { agentCatalog } from '@swirls/looms/agent'
import { approvalCatalog } from '@swirls/looms/approval'
import { eventDecoder, protocolCatalog, type EventsOfCatalog } from '@swirls/looms/core'
import { evaluatorCatalog } from '@swirls/looms/evaluator'

import { reflectCatalog } from './reflect'
import { shuttleCatalog } from './session'

/** The catalogs of every event a coding session's run records. */
export const sessionCatalogs = [
  shuttleCatalog,
  reflectCatalog,
  agentCatalog,
  approvalCatalog,
  evaluatorCatalog,
  protocolCatalog,
] as const

/** An event of a coding session's run, typed by the catalog that declares it. */
export type SessionEvent = EventsOfCatalog<(typeof sessionCatalogs)[number]>

/** A session event of one type. */
export type SessionEventOf<TType extends SessionEvent['type']> = Extract<
  SessionEvent,
  { type: TType }
>

/**
 * Decodes an event a session's run recorded into its typed `SessionEvent`, or undefined for one
 * its catalogs do not declare or whose payload they reject. It remembers each envelope.
 */
export const decodeSessionEvent = eventDecoder(sessionCatalogs)
