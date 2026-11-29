import { isOrgId } from '@shuttle/api'
import { ensurePullsQuietly } from '@shuttle/engine/bootstrap'
import { pullsRunId } from '@shuttle/engine/config'
import { loomsStub } from '@shuttle/engine/looms-stub'
import {
  ingestWebhook,
  removeComment,
  setThreadResolution,
  upsertComment,
} from '@shuttle/engine/pulls/signals'
import { isOrgAdmin, type Actor } from '@shuttle/engine/tenancy/access'
import { getInstallation, signState, verifyState } from '@shuttle/git/github/app'
import {
  normalizeWebhook,
  parseWebhookBody,
  verifyWebhookSignature,
} from '@shuttle/git/github/webhooks'

import type { ShuttleEnv } from '../env'
import { connectAccount, disconnectAccount } from '../github/accounts'
import {
  exchangeGithubCode,
  githubAuthorizeUrl,
  githubOAuthConfigured,
  listAccessibleInstallations,
} from '../github/user-link'
import { claimInstallation, orgsOfInstallation } from '../tenancy/installations'

/**
 * Routes GitHub itself calls or sends the browser back to. They carry no sign-in: a webhook is
 * checked by its signature, and the setup and callback redirects by the signed state that names
 * the organization that started them.
 */
const INSTALL_STATE = 'install:'
const LINK_STATE = 'link:'

export async function handleGithubPublicRoutes(
  request: Request,
  env: ShuttleEnv,
): Promise<Response | null> {
  const url = new URL(request.url)

  if (request.method === 'GET' && url.pathname === '/github/setup') {
    return finishSetup(url, env)
  }

  if (request.method === 'GET' && url.pathname === '/github/callback') {
    return finishLink(url, env)
  }

  if (request.method === 'POST' && url.pathname === '/github/webhooks') {
    return handleWebhook(request, env)
  }

  return null
}

/**
 * Sends a signed-in person to GitHub to connect it. This answers with a redirect, so it is not
 * on the API contract; the JSON routes are in `api/github.ts`.
 */
export async function handleGithubRoutes(
  request: Request,
  env: ShuttleEnv,
  actor: Actor,
): Promise<Response | null> {
  const url = new URL(request.url)

  if (request.method === 'GET' && url.pathname === '/github/install') {
    // Coming back from GitHub connects what was installed, which is an admin's to decide.
    return isOrgAdmin(actor)
      ? startInstall(env, actor.orgId)
      : Response.redirect(`${githubPage(env)}?github=forbidden`, 302)
  }

  return null
}

async function handleWebhook(request: Request, env: ShuttleEnv): Promise<Response> {
  const rawBody = await request.text()
  const signature = request.headers.get('X-Hub-Signature-256')

  if (!(await verifyWebhookSignature(env, rawBody, signature))) {
    return Response.json({ error: 'invalid signature' }, { status: 401 })
  }

  const eventName = request.headers.get('X-GitHub-Event') ?? ''
  const deliveryId = request.headers.get('X-GitHub-Delivery') ?? crypto.randomUUID()
  const body = parseWebhookBody(rawBody)

  if (body.kind === 'invalid-json') {
    return Response.json({ error: 'invalid json' }, { status: 400 })
  }

  if (body.kind === 'non-object-payload') {
    return Response.json({ ok: true, ignored: 'non-object-payload' })
  }

  const normalized = normalizeWebhook(eventName, deliveryId, body.payload)

  if (normalized.kind === 'ignored') {
    return Response.json({ ok: true, ignored: normalized.reason })
  }

  // Deliver the event to every organization the installation is connected to, and to no other.
  const orgIds = env.AUTH_DB ? await orgsOfInstallation(env.AUTH_DB, normalized.installationId) : []

  if (orgIds.length === 0) {
    return Response.json({ ok: true, ignored: 'installation is not connected' })
  }

  // The App is gone from the account, so every organization that used it loses the connection.
  if (normalized.kind === 'installation.removed') {
    for (const orgId of orgIds) {
      if (env.AUTH_DB) {
        await disconnectAccount(env, env.AUTH_DB, orgId, normalized.installationId)
      }
    }

    return Response.json({ ok: true })
  }

  let signals: (
    | ReturnType<typeof ingestWebhook>
    | ReturnType<typeof upsertComment>
    | ReturnType<typeof removeComment>
    | ReturnType<typeof setThreadResolution>
  )[] = []

  switch (normalized.kind) {
    case 'pull.upserted':
      signals = [
        ingestWebhook({
          kind: 'pull.upserted',
          deliveryId: normalized.deliveryId,
          installationId: normalized.installationId,
          fullName: normalized.fullName,
          number: normalized.number,
          action: normalized.action,
          title: normalized.title,
          body: normalized.body,
          url: normalized.url,
          draft: normalized.draft,
          authorLogin: normalized.authorLogin,
          authorAvatarUrl: normalized.authorAvatarUrl,
          headRef: normalized.headRef,
          headSha: normalized.headSha,
          baseRef: normalized.baseRef,
          baseSha: normalized.baseSha,
          additions: normalized.additions,
          deletions: normalized.deletions,
          updatedAt: normalized.updatedAt,
          isFork: normalized.isFork,
          stack: normalized.stack,
        }),
      ]

      break
    case 'pull.closed':
      signals = [
        ingestWebhook({
          kind: 'pull.closed',
          deliveryId: normalized.deliveryId,
          installationId: normalized.installationId,
          fullName: normalized.fullName,
          number: normalized.number,
          updatedAt: normalized.updatedAt,
        }),
      ]

      break
    case 'review.submitted':
      signals = [
        ingestWebhook({
          kind: 'review.submitted',
          deliveryId: normalized.deliveryId,
          installationId: normalized.installationId,
          fullName: normalized.fullName,
          number: normalized.number,
          verdict: normalized.verdict,
          updatedAt: normalized.updatedAt,
        }),
      ]

      break
    case 'checks.updated':
      signals = [
        ingestWebhook({
          kind: 'checks.updated',
          deliveryId: normalized.deliveryId,
          installationId: normalized.installationId,
          fullName: normalized.fullName,
          headSha: normalized.headSha,
          checkRollup: normalized.checkRollup,
          updatedAt: normalized.updatedAt,
        }),
      ]

      break
    case 'comment.upserted':
      signals = [
        upsertComment({
          fullName: normalized.fullName,
          number: normalized.number,
          comment: normalized.comment,
        }),
      ]

      break
    case 'comment.removed':
      signals = [
        removeComment({
          fullName: normalized.fullName,
          number: normalized.number,
          commentId: normalized.commentId,
        }),
      ]

      break
    case 'thread.resolution':
      signals = [
        setThreadResolution({
          fullName: normalized.fullName,
          number: normalized.number,
          rootId: normalized.rootId,
          resolved: normalized.resolved,
          updatedAt: normalized.updatedAt,
        }),
      ]

      break

    default: {
      const exhaustive: never = normalized
      void exhaustive
      break
    }
  }

  for (const orgId of orgIds) {
    await ensurePullsQuietly(env, orgId)
    await loomsStub(env.LOOMS_RUN, pullsRunId(env, orgId)).signal(signals)
  }

  return Response.json({ ok: true })
}

/** How long a person has to get through GitHub and back. */
const LINK_STATE_TTL_MS = 15 * 60 * 1000

/** The page in the web app where an organization's GitHub accounts are managed. */
function githubPage(env: ShuttleEnv): string {
  return `${env.SHUTTLE_WEB_URL ?? 'http://127.0.0.1:5180'}/settings/github`
}

/**
 * GitHub's page for installing the App on an account, which comes back to `/github/setup`.
 *
 * It asks which account when the person has more than one to choose from. When there is one,
 * it goes straight to that account: to install the App there, or to the installation's
 * settings when the App is already on it. A private App has only its owner's account, which is
 * why the web app leaves the link out once that account has the App.
 */
async function installUrl(env: ShuttleEnv, orgId: string): Promise<string | null> {
  const slug = env.GITHUB_APP_SLUG

  if (slug === undefined || slug === '') {
    return null
  }

  const state = await signState(
    env,
    `${INSTALL_STATE}${orgId}:${crypto.randomUUID()}:${Date.now()}`,
  )

  const target = new URL(`https://github.com/apps/${slug}/installations/new`)

  target.searchParams.set('state', state)

  return target.toString()
}

/**
 * The GitHub page that identifies the person, which comes back to `/github/callback`. The state
 * names the installation they just installed, the only one the callback may connect.
 */
async function authorizeUrl(
  env: ShuttleEnv,
  orgId: string,
  installationId: number,
): Promise<string> {
  return githubAuthorizeUrl(
    env,
    await signState(
      env,
      `${LINK_STATE}${orgId}:${crypto.randomUUID()}:${Date.now()}:${installationId}`,
    ),
  )
}

/**
 * Sends the person to GitHub to install the App on an account. An account that already has the
 * App is connected from the web app's GitHub page instead, which lists the ones the person can
 * access; nothing here connects an account they did not just pick.
 */
export async function startInstall(env: ShuttleEnv, orgId: string): Promise<Response> {
  const target = await installUrl(env, orgId)

  return target !== null
    ? Response.redirect(target, 302)
    : Response.json({ error: 'GITHUB_APP_SLUG is not configured' }, { status: 503 })
}

/**
 * GitHub sends the person back here once they have identified themselves, after installing the
 * App. The installation they installed is connected to their organization, if GitHub says they
 * can access it. Any other installation they can access is left for them to connect themselves.
 */
async function finishLink(url: URL, env: ShuttleEnv): Promise<Response> {
  const page = githubPage(env)
  const verified = await verifyState(env, url.searchParams.get('state') ?? '')
  const [kind, orgId, , issuedAt, installed] = verified?.split(':') ?? []
  const installationId = Number(installed)
  const code = url.searchParams.get('code')

  if (
    `${kind}:` !== LINK_STATE ||
    !isOrgId(orgId) ||
    !env.AUTH_DB ||
    !(Date.now() - Number(issuedAt) < LINK_STATE_TTL_MS)
  ) {
    return Response.redirect(`${page}?github=invalid_state`, 302)
  }

  // No code means the person declined on GitHub.
  if (code === null || code === '') {
    return Response.redirect(`${page}?github=error`, 302)
  }

  try {
    const userToken = await exchangeGithubCode(env, code)

    const installation = (await listAccessibleInstallations(env, userToken)).find(
      (item) => item.id === installationId,
    )

    if (installation === undefined) {
      return Response.redirect(`${page}?github=not_found`, 302)
    }

    await connectAccount(env, env.AUTH_DB, orgId, installation)

    return Response.redirect(`${page}?github=connected`, 302)
  } catch (error) {
    console.error('github link failed', error)

    return Response.redirect(`${page}?github=error`, 302)
  }
}

/**
 * GitHub sends the person here after installing the App, or after changing an installation.
 *
 * With the OAuth client configured, the installation id in the URL is not trusted: the person is
 * sent on to identify themselves, and it is connected only if GitHub says they can access it.
 * A change to an existing installation arrives with no state at all and connects nothing; the
 * person lands on the GitHub page, where they are signed in.
 *
 * A person who cannot install the App on the account they picked only sends its owners a
 * request. Nothing is installed yet, so there is nothing to connect until an owner approves.
 */
export async function finishSetup(url: URL, env: ShuttleEnv): Promise<Response> {
  const page = githubPage(env)

  if (url.searchParams.get('setup_action') === 'request') {
    return Response.redirect(`${page}?github=requested`, 302)
  }

  const installationId = Number(url.searchParams.get('installation_id'))
  const state = url.searchParams.get('state') ?? ''
  const verified = await verifyState(env, state)
  const orgId = verified?.startsWith(INSTALL_STATE) === true ? verified.split(':')[1] : undefined
  const named = Number.isFinite(installationId) && installationId > 0

  if (githubOAuthConfigured(env)) {
    return Response.redirect(
      isOrgId(orgId) && named ? await authorizeUrl(env, orgId, installationId) : page,
      302,
    )
  }

  if (!named) {
    return Response.redirect(`${page}?github=missing_installation`, 302)
  }

  if (!isOrgId(orgId) || !env.AUTH_DB) {
    return Response.redirect(`${page}?github=invalid_state`, 302)
  }

  try {
    const installation = await getInstallation(env, installationId)

    if (!installation) {
      return Response.redirect(`${page}?github=not_found`, 302)
    }

    // Nothing here proves the person can access this installation, so it can only be taken
    // while no organization has it. With a client id and secret set, connecting goes through
    // GitHub sign-in instead, and an installation can be connected to several organizations.
    if (!(await claimInstallation(env.AUTH_DB, installation.id, orgId))) {
      return Response.redirect(`${page}?github=already_connected`, 302)
    }

    await connectAccount(env, env.AUTH_DB, orgId, installation)

    return Response.redirect(`${page}?github=connected`, 302)
  } catch (error) {
    console.error('github setup failed', error)
    return Response.redirect(`${page}?github=error`, 302)
  }
}
