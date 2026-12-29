import type { CredentialPayload } from '../credentials/store'
import type { HarnessId, VendorHarnessId } from '../harness'
import { NO_PAYER, type TurnPayer } from '../llm'

/**
 * Whose credential a vendor agent turn runs on: the host port for credentials.
 *
 * A turn runs on the credential of the person it is working for and never on another person's.
 * That person's sign-in with a vendor is kept by Shuttle, in the organization's workspace run; no
 * port reads it, holds it or supplies one. What a host adds is API keys: an organization's, for
 * turns nobody asked for, or one a person gave it.
 */
export type CredentialOwner =
  | { readonly kind: 'person'; readonly userId: string }
  | { readonly kind: 'organization'; readonly orgId: string }

/**
 * What a turn is about to run, for the port to decide whose credential it takes. Also what a
 * session runs on, for deciding where it works (see `session/session-owner.ts`): then `harness`
 * may be `shuttle`, Shuttle's own loop, which runs on the organization's model key or the
 * deployment's.
 */
export interface TurnCredentialRequest {
  readonly runId: string
  readonly orgId: string | null
  readonly harness: HarnessId
  /**
   * The person the turn is working for, or null when nobody has asked for anything or an
   * organization's service asked.
   */
  readonly sponsorId: string | null
  /**
   * The agents that person has connected with Shuttle, from the sign-ins kept for them. Empty
   * when there is no sponsor. Where sandboxes are personal it says that they connected, not that
   * the sign-in is on any one machine.
   */
  readonly sponsorConnected: readonly HarnessId[]
}

export interface CredentialAccess {
  readonly owner: CredentialOwner
  readonly harness: VendorHarnessId
  readonly orgId: string | null
}

export interface CredentialPort {
  /**
   * Whose credential the turn runs on: the person it is working for (`sponsorId`), an
   * organization, or null for nobody's. An answer that names any other person counts as nobody.
   * Asked once for each vendor turn. Where sandboxes are personal it is also asked for the
   * session's own harness, `shuttle` included, once for each person the session works for: a
   * session whose harness runs on that person's credential works in their own sandbox, and any
   * other in the sandbox it was bound to. A person's own sandbox runs only their turns.
   */
  ownerOf(request: TurnCredentialRequest): CredentialOwner | null | Promise<CredentialOwner | null>
  /**
   * API keys the host holds for `owner`, as environment variables for the agent process. Null
   * when it holds none, and then a person's turn runs on the sign-in Shuttle keeps for them.
   */
  apiKeys?(access: CredentialAccess): Promise<Readonly<Record<string, string>> | null>
  /**
   * The OpenRouter key Shuttle's own agent loop uses for a run, so the organization it works for
   * pays for it. Null, or no `modelKey`, and the run uses the deployment's `OPENROUTER_API_KEY`.
   * With neither, the loop cannot run: a turn says that it needs a key, and a session cannot be
   * switched to it. Also asked when a session's agent is shown or switched.
   */
  modelKey?(request: ModelKeyRequest): Promise<string | null>
}

/** Which run is about to call a model, and the organization it belongs to. */
export interface ModelKeyRequest {
  readonly runId: string
  readonly orgId: string | null
}

/** Shuttle's own behaviour: the person the turn is working for, and nobody when no one asked. */
export const sponsorCredentials: CredentialPort = {
  ownerOf: ({ sponsorId }) => (sponsorId === null ? null : { kind: 'person', userId: sponsorId }),
}

/** Who the turn is shown as billed to. */
export function billedToLabel(owner: CredentialOwner): string {
  return owner.kind === 'person' ? owner.userId : `org:${owner.orgId}`
}

/** Who pays for a turn that runs on `owner`'s credential: nobody in particular without one. */
export function payerOf(owner: CredentialOwner | null): TurnPayer {
  if (owner === null) {
    return NO_PAYER
  }

  return owner.kind === 'person'
    ? { kind: 'person', id: owner.userId }
    : { kind: 'organization', id: owner.orgId }
}

/** Where Shuttle keeps each person's own sign-in: the workspace run of their organization. */
export interface SignInStore {
  getCredential(userId: string, harness: VendorHarnessId): Promise<CredentialPayload | null>
  putCredential(userId: string, harness: VendorHarnessId, payload: CredentialPayload): Promise<void>
}

/** What one turn runs on, and where what it learned is kept. */
export interface TurnCredentials {
  readonly owner: CredentialOwner | null
  get(harness: VendorHarnessId): Promise<CredentialPayload | null>
  /** Stores what a turn learned, such as a refreshed sign-in. */
  put(harness: VendorHarnessId, payload: CredentialPayload): Promise<void>
  /**
   * Whether a sign-in the turn refreshes could be kept: only a person's is. For anyone else the
   * sandbox's sign-in files are never read back.
   */
  readonly keepsSignIn: boolean
}

/**
 * Whose credential the turn `request` describes runs on, as the port answers. An answer that
 * names a person other than the sponsor counts as nobody. Asked once per turn: the turn's
 * placement and its credentials are both worked out from this one answer.
 */
export async function resolveTurnOwner(
  port: CredentialPort,
  request: TurnCredentialRequest,
): Promise<CredentialOwner | null> {
  const named = await port.ownerOf(request)

  return named !== null && named.kind === 'person' && named.userId !== request.sponsorId
    ? null
    : named
}

/**
 * The credentials of the turn `request` describes, which runs on `owner` (`resolveTurnOwner`).
 * The host's keys come first. A person without one runs on their own sign-in, which only ever
 * travels between `signIns` and their turns.
 */
export function turnCredentials(
  port: CredentialPort,
  signIns: SignInStore,
  request: Pick<TurnCredentialRequest, 'orgId'>,
  owner: CredentialOwner | null,
): TurnCredentials {
  const fromHost = new Set<VendorHarnessId>()

  return {
    owner,
    keepsSignIn: owner?.kind === 'person',
    get: async (harness) => {
      if (owner === null) {
        return null
      }

      const keys = (await port.apiKeys?.({ owner, harness, orgId: request.orgId })) ?? null

      if (keys !== null && Object.keys(keys).length > 0) {
        fromHost.add(harness)

        return { env: keys }
      }

      fromHost.delete(harness)

      return owner.kind === 'person' ? signIns.getCredential(owner.userId, harness) : null
    },
    put: async (harness, payload) => {
      if (owner !== null && owner.kind === 'person' && !fromHost.has(harness)) {
        await signIns.putCredential(owner.userId, harness, payload)
      }
    },
  }
}
