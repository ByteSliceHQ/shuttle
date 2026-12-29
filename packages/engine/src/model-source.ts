import { orgOfRun } from '@shuttle/api'
import type { LlmAdapter } from '@swirls/looms/agent'

import type { EngineEnv } from './env'
import { sponsorCredentials, type CredentialPort } from './ports/credentials'
import type { HostLlmPort } from './ports/host'
import { present } from './present'

/** What Shuttle's own agent loop calls a model with. */
export type ModelSource =
  /** The host's own adapter (`HostPorts.llm`). */
  | { readonly kind: 'host'; readonly llm: LlmAdapter }
  /** An OpenRouter key: the organization's (`CredentialPort.modelKey`), or the deployment's. */
  | { readonly kind: 'key'; readonly key: string; readonly payer: 'organization' | 'deployment' }
  /** The offline placeholder, which a deployment asks for with `SHUTTLE_LLM=stub`. */
  | { readonly kind: 'stub' }
  /** Nothing. The loop cannot run. */
  | { readonly kind: 'none' }

type ModelEnv = Pick<EngineEnv, 'OPENROUTER_API_KEY' | 'SHUTTLE_LLM'>

/**
 * What a run's model calls are made with, asked on each call so a key the organization adds,
 * changes or removes is taken up. The host's adapter comes first, then the organization's key,
 * then the deployment's. The placeholder stands in for a missing key only where it was asked for.
 */
export async function modelSource(
  env: ModelEnv,
  credentialPort: CredentialPort,
  hostLlm: HostLlmPort | null | undefined,
  runId: string | undefined,
): Promise<ModelSource> {
  let key: string | null = null

  if (runId !== undefined && runId !== '') {
    const request = { orgId: orgOfRun(runId), runId }
    const llm = (await hostLlm?.resolve(request)) ?? null

    if (llm !== null) {
      return { kind: 'host', llm }
    }

    key = (await credentialPort.modelKey?.(request)) ?? null
  }

  if (key !== null && key !== '') {
    return { kind: 'key', key, payer: 'organization' }
  }

  // An empty key is still the host's answer for the organization, so it does not run on the
  // deployment's.
  const deployment = key === null ? present(env.OPENROUTER_API_KEY) : undefined

  if (deployment !== undefined) {
    return { kind: 'key', key: deployment, payer: 'deployment' }
  }

  return { kind: env.SHUTTLE_LLM === 'stub' ? 'stub' : 'none' }
}

/** What to tell a person whose agent has no model to call, and what they can do about it. */
export function needsModelKey(credentialPort: CredentialPort): string {
  return credentialPort.modelKey === undefined
    ? 'This agent needs a model key, and this Shuttle has none. Set OPENROUTER_API_KEY and restart Shuttle, or pick another agent.'
    : 'This agent needs a model key, and your organization has none. Add an OpenRouter key for your organization, or pick another agent.'
}

/**
 * Why Shuttle's own loop cannot run on `runId`, or null when it can. A host that could not be
 * asked is not taken to have said no: the turn asks again.
 */
export async function ownLoopUnavailable(
  env: ModelEnv & Pick<EngineEnv, 'CREDENTIALS'>,
  hostLlm: HostLlmPort | null | undefined,
  runId: string,
): Promise<string | null> {
  const credentialPort = env.CREDENTIALS ?? sponsorCredentials
  const source = await modelSource(env, credentialPort, hostLlm, runId).catch(() => null)

  return source?.kind === 'none' ? needsModelKey(credentialPort) : null
}
