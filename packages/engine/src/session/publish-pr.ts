import { Schema } from 'effect'

import { orgOfRun } from '@shuttle/api'
import { findRepo, githubFullName, type RepoRef } from '@shuttle/core/repo-ref'
import { GITHUB_NOT_CONNECTED_TO_OPEN } from '@shuttle/git/github/pulls'
import { asJson } from '@swirls/looms/core'

import { pullsRunId } from '../config'
import type { EngineEnv } from '../env'
import { sandboxStub } from '../env'
import { loomsStub } from '../looms-stub'
import { recordPublished } from '../pulls/signals'
import { readSandboxBinding, sandboxNameForSession } from './bind-sandbox'
import { changeHostFor } from './change-host'
import { prepareSessionSandbox } from './handoff'
import { mirrorRepoStack, type MirroredStack } from './mirror-stack'
import { ChangeReviewSchema, shuttleModule } from './scope'
import { writeSessionStacks } from './session-stacks'
import {
  sessionStacksOf,
  stackKey,
  type PullRequestOpener,
  type SessionStacks,
} from './stack-state'

/** A published layer as the session's state holds it: this release's `review`, or an earlier one's `pull`. */
const StackLayerSchema = Schema.Struct({
  layer: Schema.Finite,
  branch: Schema.String,
  parentBranch: Schema.String,
  review: Schema.optional(Schema.NullOr(ChangeReviewSchema)),
  pull: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        number: Schema.Finite,
        url: Schema.String,
        draft: Schema.Boolean,
      }),
    ),
  ),
  remoteSha: Schema.String,
  publishedTree: Schema.String,
  baseSha: Schema.optional(Schema.String),
})

const PublishPullSchema = Schema.Struct({
  approvalId: Schema.String,
  threadId: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.String,
  body: Schema.String,
  draft: Schema.Boolean,
  repos: Schema.Array(Schema.String),
  repo: Schema.optional(Schema.NullOr(Schema.String)),
  stackId: Schema.optional(Schema.NullOr(Schema.Finite)),
  layer: Schema.optional(Schema.NullOr(Schema.Finite)),
  approvedBy: Schema.optional(Schema.NullOr(Schema.String)),
  openAs: Schema.optional(
    Schema.NullOr(Schema.Union([Schema.Literal('you'), Schema.Literal('shuttle')])),
  ),
  stacks: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        layers: Schema.Array(StackLayerSchema),
        native: Schema.NullOr(
          Schema.Union([
            Schema.Struct({ number: Schema.Finite, url: Schema.String }),
            Schema.Struct({ error: Schema.String }),
          ]),
        ),
      }),
    ),
  ),
})

/** True for a string that is neither missing nor empty. */
function isPresent(value: string | undefined | null): value is string {
  return value !== undefined && value !== null && value !== ''
}

/**
 * Who opens the new pull requests of a publish: the host's user `approvedBy`, with their own
 * GitHub token, or the App (`userId: null`).
 *
 * The App opens them when the approver chose `shuttle`, or when no person approved (the host's
 * policy did). An approver who chose `you` and has no GitHub account connected gets an error
 * rather than a pull request in the App's name. With no choice made, the approver opens them
 * when the host can act as them, and the App otherwise.
 */
export async function pullRequestOpener(
  env: Pick<EngineEnv, 'GITHUB_PEOPLE'>,
  openAs: PullRequestOpener | null,
  approvedBy: string | null,
): Promise<{ readonly userId: string | null } | { readonly error: string }> {
  if (openAs === 'shuttle' || !isPresent(approvedBy)) {
    return { userId: null }
  }

  const token = await env.GITHUB_PEOPLE?.tokenOf(approvedBy).catch(() => null)
  const connected = isPresent(token?.trim())

  if (connected) {
    return { userId: approvedBy }
  }

  return openAs === 'you' ? { error: GITHUB_NOT_CONNECTED_TO_OPEN } : { userId: null }
}

export function createPublishPullRequestEffect(env: EngineEnv, storage?: DurableObjectStorage) {
  return shuttleModule.effect({
    type: 'shuttle.publishPullRequest',
    placement: 'local',
    input: PublishPullSchema,
    execute: async (input, ctx) => {
      const binding = await readSandboxBinding(storage, ctx.runId)

      if (!binding) {
        return publishFailed(input.approvalId, 'Sandbox is not bound for this session')
      }

      const sandbox = sandboxStub(
        env,
        await sandboxNameForSession(env, storage, ctx.runId, binding.sandboxName),
      )

      // Repositories are named by id; a name an agent read elsewhere (a directory, or `owner/name`
      // on GitHub) finds the same one.
      const stampedRepo = isPresent(input.repo) ? findRepo(binding.repos, input.repo) : undefined

      const selected = isPresent(input.repo)
        ? stampedRepo === undefined
          ? []
          : [stampedRepo]
        : input.repos.length > 0
          ? binding.repos.filter((repo) =>
              input.repos.some((name) => findRepo([repo], name) !== undefined),
            )
          : binding.repos

      if (selected.length === 0) {
        return publishFailed(input.approvalId, 'No matching linked repositories to publish')
      }

      // Settled before anything is pushed: someone who asked to open the pull request themselves
      // and cannot is told so, with no branch left behind.
      const opener = selected.some((repo) => repo.origin.kind === 'github')
        ? await pullRequestOpener(env, input.openAs ?? null, input.approvedBy ?? null)
        : { userId: null }

      if ('error' in opener) {
        return publishFailed(input.approvalId, opener.error)
      }

      try {
        await prepareSessionSandbox(env, storage, ctx.runId, binding)

        const priorStacks: SessionStacks = sessionStacksOf(asJson(input.stacks ?? {}))
        const nextStacks = { ...priorStacks }
        const mirrored: { repo: RepoRef; result: MirroredStack }[] = []

        for (const repo of selected) {
          // The stamp describes the proposing repo; other repos publish their current stack.
          const stamped = repo.id === stampedRepo?.id

          const result = await mirrorRepoStack(
            changeHostFor(env, repo),
            sandbox,
            ctx.runId,
            repo,
            {
              title: input.title,
              body: input.body,
              draft: input.draft,
              stackId: stamped ? (input.stackId ?? null) : null,
              layer: stamped ? (input.layer ?? null) : null,
              openAsUserId: opener.userId,
              changePrefix: binding.changeBranches?.prefix ?? null,
            },
            priorStacks,
          )

          mirrored.push({ repo, result })
          nextStacks[stackKey(repo.id, result.stackId)] = result.stack
        }

        if (mirrored.every(({ result }) => result.layers.length === 0)) {
          const checked = selected
            .map((repo) => `/workspace/.wt/${ctx.runId}/${repo.dir}`)
            .join(', ')

          return publishFailed(
            input.approvalId,
            `No file changes to publish in ${checked}. Edits under /workspace/repos are never published`,
          )
        }

        await writeSessionStacks(storage, ctx.runId, nextStacks)

        const pullsStub = loomsStub(env.LOOMS_RUN, pullsRunId(env, orgOfRun(ctx.runId)))

        // Only pull requests are recorded on the organization's pulls run: a change that is a
        // branch has nothing there to show.
        for (const layer of mirrored.flatMap(({ result }) => result.layers)) {
          const pull = layer.github

          if (layer.outcome === 'unchanged' || pull === undefined) {
            continue
          }

          const published = {
            installationId: pull.installationId,
            fullName: pull.fullName,
            number: pull.number,
            title: pull.title,
            body: pull.body,
            url: pull.url,
            draft: pull.draft,
            author: { login: pull.authorLogin, avatarUrl: pull.authorAvatarUrl },
            headRef: pull.headRef,
            headSha: layer.headSha,
            baseRef: pull.baseRef,
            baseSha: layer.baseSha,
            additions: layer.additions,
            deletions: layer.deletions,
            updatedAt: pull.updatedAt,
            isFork: pull.isFork,
            runId: ctx.runId,
          }

          const signals = recordPublished(
            isPresent(input.threadId) ? { ...published, threadId: input.threadId } : published,
          )

          await pullsStub.signal(Array.isArray(signals) ? signals : [signals])
        }

        return mirrored.flatMap(({ repo, result }) => {
          if (result.layers.length === 0) {
            return []
          }

          const outcomeByLayer = new Map(
            result.layers.map((layer) => [layer.layer, layer.outcome] as const),
          )

          const label = githubFullName(repo) ?? repo.label

          return [
            shuttleModule.input('pr.published', {
              approvalId: input.approvalId,
              threadId: input.threadId ?? null,
              pulls: result.layers.flatMap((layer) =>
                layer.review.kind === 'pull_request'
                  ? [
                      {
                        fullName: label,
                        number: layer.review.number,
                        url: layer.review.url,
                        draft: layer.review.draft,
                        outcome: layer.outcome,
                        layer: layer.layer,
                        // Who opened it is GitHub's answer, not the choice that was made.
                        openedBy:
                          layer.outcome === 'opened' ? layer.github?.authorLogin : undefined,
                      },
                    ]
                  : [],
              ),
              repo: repo.id,
              repoLabel: label,
              stackId: result.stackId,
              layers: result.stack.layers.map((layer) => ({
                layer: layer.layer,
                branch: layer.branch,
                parentBranch: layer.parentBranch,
                review: layer.review,
                outcome: outcomeByLayer.get(layer.layer),
                remoteSha: layer.remoteSha,
                publishedTree: layer.publishedTree,
                baseSha: layer.baseSha,
              })),
              stack: result.stack.native ?? undefined,
            }),
          ]
        })
      } catch (error) {
        return publishFailed(
          input.approvalId,
          error instanceof Error ? error.message : String(error),
        )
      }
    },
  })
}

/** Returned rather than emitted: `ctx.emit` events are live-only and never reach the session thread. */
function publishFailed(approvalId: string, error: string) {
  return [shuttleModule.input('pr.publish_failed', { approvalId, error })]
}
