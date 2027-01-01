import type { RepoRef } from '@shuttle/core/repo-ref'
import type {
  ChangesetResult,
  LayerChangesetInput,
  SealLayerResult,
  StackStatus,
} from '@shuttle/sandbox/workspace'

import type { ChangeHost, ChangeReview, GithubPullDetails, NativeChangeStack } from './change-host'
import { planStackPublish } from './plan-stack-publish'
import {
  stackKey,
  type SessionRepoStack,
  type SessionStackLayer,
  type SessionStacks,
} from './stack-state'

export type PublishOutcome = 'opened' | 'updated' | 'unchanged'

export interface MirrorSandbox {
  stackStatus(runId: string, repoName: string, defaultBranch: string): Promise<StackStatus>
  sealLayer(runId: string, repoName: string, message: string): Promise<SealLayerResult>
  layerChangeset(
    runId: string,
    repoName: string,
    input: LayerChangesetInput,
  ): Promise<ChangesetResult>
}

/** One layer as a publish left it. */
export interface PublishedLayerResult {
  /** The id of the repository the layer was published in. */
  readonly repo: string
  readonly dir: string
  readonly layer: number
  /** The branch the layer is published on. */
  readonly branch: string
  /** The published branch it is based on: the default branch, or the layer below's. */
  readonly parentBranch: string
  /** The commit it was made on: the session's base for layer 1, the layer below's head otherwise. */
  readonly baseSha: string
  readonly headSha: string
  readonly publishedTree: string
  readonly review: ChangeReview
  readonly outcome: PublishOutcome
  readonly additions: number
  readonly deletions: number
  /** What GitHub said of the layer's pull request, when the change host is GitHub and opened or updated one. */
  readonly github?: GithubPullDetails
}

export interface MirrorInput {
  readonly title: string
  readonly body: string
  readonly draft: boolean
  /** Stack stamped at propose time; null publishes the worktree's current stack. */
  readonly stackId: number | null
  /** Layer the title and body describe; null means the current (or top) layer. */
  readonly layer: number | null
  /**
   * The host's user who opens the new pull requests in their own name. Null: the host's own
   * identity (the App) opens them. The commits are the App's either way.
   */
  readonly openAsUserId?: string | null
  /**
   * The host's prefix for published branches: layer n of the first stack is `<prefix>-<n>` and of
   * stack s after it `<prefix>-<s>-<n>`. Absent: each layer is published on its local branch.
   */
  readonly changePrefix?: string | null
}

/** The branch a layer is published on. */
export function publishedBranch(
  changePrefix: string | null | undefined,
  stackId: number,
  layer: number,
  localBranch: string,
): string {
  if (changePrefix === undefined || changePrefix === null || changePrefix === '') {
    return localBranch
  }

  return stackId === 1 ? `${changePrefix}-${layer}` : `${changePrefix}-${stackId}-${layer}`
}

export interface MirroredStack {
  readonly stackId: number
  readonly layers: readonly PublishedLayerResult[]
  readonly stack: SessionRepoStack
}

/** Where a layer is published: the commit and branch the next layer parents onto. */
interface RemoteParent {
  readonly sha: string
  readonly branch: string
}

/**
 * Seal the current layer (restacking above it), then publish one stack through `host`.
 *
 * Changeset rule: each layer's files are the local diff from its local parent
 * (session base for layer 1, layer n-1 branch otherwise), committed onto the
 * parent's published commit. Layers below the lowest changed layer are unchanged,
 * so local and remote parent trees match. Empty deltas are skipped. A session that merged the
 * default branch has a new base, and its first layer is published again on it, whatever its tree.
 */
export async function mirrorRepoStack(
  host: ChangeHost,
  sandbox: MirrorSandbox,
  runId: string,
  repo: RepoRef,
  input: MirrorInput,
  priorStacks: SessionStacks,
): Promise<MirroredStack> {
  await sandbox.sealLayer(runId, repo.dir, input.title)

  const status = await sandbox.stackStatus(runId, repo.dir, repo.defaultBranch)
  const stackId = input.stackId ?? status.currentStack
  const summary = status.stacks.find((entry) => entry.stack === stackId)
  const lastLayer = summary?.layers.at(-1)

  if (summary === undefined || lastLayer === undefined) {
    throw new Error(`Stack ${stackId} does not exist in ${repo.label}`)
  }

  if (summary.baseSha === '') {
    throw new Error(`No session base commit recorded for ${repo.label} stack ${stackId}`)
  }

  const targetLayer =
    input.layer ?? (stackId === status.currentStack ? status.currentLayer : lastLayer.layer)

  const prior = priorStacks[stackKey(repo.id, stackId)] ?? null
  const priorByLayer = new Map((prior?.layers ?? []).map((layer) => [layer.layer, layer]))

  // A layer published before bases were recorded has none to compare, and is left as it is.
  const publishedBase = priorByLayer.get(1)?.baseSha

  const plan = planStackPublish(
    summary.layers.map((layer) => ({
      layer: layer.layer,
      branch: layer.branch,
      parentBranch: layer.parentBranch,
      localTree: layer.treeSha,
      publishedTree: priorByLayer.get(layer.layer)?.publishedTree ?? null,
      baseMoved:
        layer.layer === 1 && publishedBase !== undefined && publishedBase !== summary.baseSha,
    })),
  )

  const remoteByLayer = new Map<number, RemoteParent>([
    [0, { sha: summary.baseSha, branch: repo.defaultBranch }],
  ])

  for (const layer of prior?.layers ?? []) {
    if (layer.review !== null) {
      remoteByLayer.set(layer.layer, { sha: layer.remoteSha, branch: layer.branch })
    }
  }

  const published = new Map<number, PublishedLayerResult>()

  for (const planned of plan) {
    const remoteParent = remoteByLayer.get(planned.layer - 1)

    if (!remoteParent) {
      throw new Error(
        `Layer ${planned.layer - 1} of ${repo.label} stack ${stackId} has no published commit to stack on`,
      )
    }

    const localParent =
      planned.layer === 1
        ? summary.baseSha
        : summary.layers.find((layer) => layer.layer === planned.layer - 1)?.branch

    if (localParent === undefined || localParent === '') {
      throw new Error(`Layer ${planned.layer - 1} of ${repo.label} stack ${stackId} is missing`)
    }

    const { files } = await sandbox.layerChangeset(runId, repo.dir, {
      parentRef: localParent,
      layerRef: planned.branch,
    })

    if (files.length === 0) {
      remoteByLayer.set(planned.layer, remoteParent)
      continue
    }

    const isTarget = planned.layer === targetLayer
    const priorLayer = priorByLayer.get(planned.layer)

    const wanted =
      priorLayer?.branch ??
      publishedBranch(input.changePrefix, stackId, planned.layer, planned.branch)

    const committed = await host.commit({
      runId,
      repo,
      baseSha: remoteParent.sha,
      branch: wanted,
      files,
      message: isTarget ? input.title : `Shuttle layer ${planned.layer}`,
    })

    // A store that does not move branches may have put the layer on a fresh one.
    const branch = committed.branch

    remoteByLayer.set(planned.layer, { sha: committed.sha, branch })

    const existing = priorLayer?.review ?? null

    // A new review takes the publish's title; an existing one is retitled only for the layer
    // the title describes.
    const opened = await host.open({
      runId,
      repo,
      branch,
      base: remoteParent.branch,
      title: existing === null || isTarget ? input.title : null,
      body: existing === null || isTarget ? input.body : null,
      draft: input.draft,
      existing,
      openAsUserId: input.openAsUserId ?? null,
    })

    const { github, ...review } = opened

    const result: PublishedLayerResult = {
      repo: repo.id,
      dir: repo.dir,
      layer: planned.layer,
      branch,
      parentBranch: remoteParent.branch,
      baseSha: remoteParent.sha,
      headSha: committed.sha,
      publishedTree: planned.localTree,
      review: reviewOnly(review),
      outcome: existing === null ? 'opened' : 'updated',
      additions: files.filter((file) => file.status !== 'deleted').length,
      deletions: files.filter((file) => file.status === 'deleted').length,
    }

    published.set(planned.layer, github === undefined ? result : { ...result, github })
  }

  const layers: SessionStackLayer[] = []
  const results: PublishedLayerResult[] = []

  for (const layer of summary.layers) {
    const fresh = published.get(layer.layer)
    const priorLayer = priorByLayer.get(layer.layer)

    if (fresh) {
      results.push(fresh)

      layers.push({
        layer: fresh.layer,
        branch: fresh.branch,
        parentBranch: fresh.parentBranch,
        review: fresh.review,
        remoteSha: fresh.headSha,
        publishedTree: fresh.publishedTree,
        baseSha: fresh.baseSha,
      })
    } else if (priorLayer) {
      layers.push(priorLayer)

      if (priorLayer.review !== null) {
        results.push(unchangedResult(priorLayer, priorLayer.review, repo, remoteByLayer))
      }
    }
  }

  const native =
    published.size > 0 && host.stack !== undefined
      ? await registerNativeStack(host, runId, repo, prior, layers)
      : (prior?.native ?? null)

  return { stackId, layers: results, stack: { layers, native } }
}

/** A review without anything a change host added beside it. */
function reviewOnly(review: ChangeReview): ChangeReview {
  return review.kind === 'pull_request'
    ? { kind: 'pull_request', number: review.number, url: review.url, draft: review.draft }
    : { kind: 'branch' }
}

function unchangedResult(
  priorLayer: SessionStackLayer,
  review: ChangeReview,
  repo: RepoRef,
  remoteByLayer: ReadonlyMap<number, RemoteParent>,
): PublishedLayerResult {
  return {
    repo: repo.id,
    dir: repo.dir,
    layer: priorLayer.layer,
    branch: priorLayer.branch,
    parentBranch: priorLayer.parentBranch,
    baseSha: priorLayer.baseSha ?? remoteByLayer.get(priorLayer.layer - 1)?.sha ?? '',
    headSha: priorLayer.remoteSha,
    publishedTree: priorLayer.publishedTree,
    review,
    outcome: 'unchanged',
    additions: 0,
    deletions: 0,
  }
}

function pullNumberOf(layer: SessionStackLayer): number | null {
  return layer.review?.kind === 'pull_request' ? layer.review.number : null
}

/** One native stack per local stack, where the host has them; a single review never registers. */
async function registerNativeStack(
  host: ChangeHost,
  runId: string,
  repo: RepoRef,
  prior: SessionRepoStack | null,
  layers: readonly SessionStackLayer[],
): Promise<SessionRepoStack['native']> {
  const reviews = layers.flatMap((layer) => (layer.review === null ? [] : [layer.review]))

  const existing: NativeChangeStack | null =
    prior?.native && 'number' in prior.native ? prior.native : null

  if (
    host.stack === undefined ||
    reviews.filter((review) => review.kind === 'pull_request').length < 2
  ) {
    return prior?.native ?? null
  }

  try {
    if (existing) {
      const already = new Set(
        (prior?.layers ?? []).flatMap((layer) => {
          const number = pullNumberOf(layer)

          return number === null ? [] : [number]
        }),
      )

      const added = reviews.filter(
        (review) => review.kind === 'pull_request' && !already.has(review.number),
      )

      if (added.length === 0) {
        return existing
      }

      return await host.stack({ runId, repo, reviews: added, existing })
    }

    return await host.stack({ runId, repo, reviews, existing: null })
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
