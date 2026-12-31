import type { PreviewBrowserPolicy } from '@shuttle/sandbox/bridge/browser/protocol'

/**
 * What the session's permissions need to know of an agent, whoever declared it. Nothing here
 * goes by an agent's name: a host's agent is held to the same rules as Shuttle's own.
 */
export interface AgentTraits {
  /**
   * True for an agent that must never change anything, whatever the session allows. Such an
   * agent cannot run on a vendor agent, which runs tools of its own that the engine cannot hold
   * to reading.
   */
  readonly readOnly: boolean
  /** True where the session's limit on model turns for one handed-over task applies. */
  readonly turnLimited: boolean
  /**
   * True for an agent declared by its own instructions: where a vendor agent runs its turns, the
   * vendor agent is given them. False for one built from a ready definition, whose instructions
   * a vendor agent is not sent.
   */
  readonly instructsVendor: boolean
  /**
   * When set, vendor turns for this agent expose Shuttle's unattended `browse_preview` MCP tool
   * (with its loopback port policy, if given).
   */
  readonly previewBrowser?: boolean | PreviewBrowserPolicy
}

/** The traits an agent was declared with, or null for one no team declares. */
export type AgentTraitsOf = (agent: string) => AgentTraits | null

/** The traits Shuttle's own agents are declared with. */
export const SHUTTLE_TRAITS = {
  worker: { readOnly: false, turnLimited: true, instructsVendor: false },
  reviewer: { readOnly: true, turnLimited: false, instructsVendor: false },
} as const satisfies Record<string, AgentTraits>

const BY_NAME: ReadonlyMap<string, AgentTraits> = new Map(Object.entries(SHUTTLE_TRAITS))

/** The traits of Shuttle's own agents by name: what a run with no declared teams goes by. */
export function shuttleTraits(agent: string): AgentTraits | null {
  return BY_NAME.get(agent) ?? null
}
