import { Predicate } from 'effect'

import type { PullRequestOpener } from '@shuttle/api'
import { findRepo, githubFullName, type RepoRef } from '@shuttle/core/repo-ref'
import type { SessionEventOf } from '@shuttle/core/session-events'
import { asJson, isJsonObject, type JsonObject, type JsonValue } from '@swirls/looms/core'

import { jsonObject } from '../json'
import type { ChangeReview } from './change-host'

/** What an agent proposed to publish, as the session's catalog declares it. */
type PrProposed = SessionEventOf<'shuttle.pr.proposed'>['payload']

/** What a publish did, as the session's catalog declares it. */
type PrPublished = SessionEventOf<'shuttle.pr.published'>['payload']

type PublishedLayer = NonNullable<PrPublished['layers']>[number]

export interface SessionStackLayer {
  readonly layer: number
  /** The branch the layer is published on. */
  readonly branch: string
  /** The published branch it is based on: the default branch, or the layer below's. */
  readonly parentBranch: string
  /** How it is reviewed: its pull request on GitHub, or its branch. Null: not published. */
  readonly review: ChangeReview | null
  /** The published commit. */
  readonly remoteSha: string
  readonly publishedTree: string
  /** The commit it was made on. Absent for a layer an earlier release published. */
  readonly baseSha?: string
}

/** The pull request a layer is reviewed in, when it is one. */
export function layerPull(
  layer: Pick<SessionStackLayer, 'review'> | undefined,
): { readonly number: number; readonly url: string; readonly draft: boolean } | null {
  return layer?.review?.kind === 'pull_request' ? layer.review : null
}

/**
 * One published layer read from JSON: as this release writes it (`review`), or as an earlier one
 * did (`pull`, a pull request or null). Null for anything that is not a published layer.
 */
export function stackLayerOf(entry: JsonValue): SessionStackLayer | null {
  if (!isJsonObject(entry)) {
    return null
  }

  const layer = Predicate.isNumber(entry.layer) ? entry.layer : null
  const branch = Predicate.isString(entry.branch) ? entry.branch : null
  const parentBranch = Predicate.isString(entry.parentBranch) ? entry.parentBranch : null
  const remoteSha = Predicate.isString(entry.remoteSha) ? entry.remoteSha : null
  const publishedTree = Predicate.isString(entry.publishedTree) ? entry.publishedTree : null

  if (
    layer === null ||
    layer === 0 ||
    !isPresent(branch) ||
    !isPresent(parentBranch) ||
    !isPresent(remoteSha) ||
    !isPresent(publishedTree)
  ) {
    return null
  }

  const read: SessionStackLayer = {
    layer,
    branch,
    parentBranch,
    remoteSha,
    publishedTree,
    review: reviewOf(entry),
  }

  return Predicate.isString(entry.baseSha) && entry.baseSha !== ''
    ? { ...read, baseSha: entry.baseSha }
    : read
}

function reviewOf(entry: JsonObject): ChangeReview | null {
  const review = isJsonObject(entry.review) ? entry.review : null

  if (review?.kind === 'branch') {
    return { kind: 'branch' }
  }

  const pull =
    review?.kind === 'pull_request' ? review : isJsonObject(entry.pull) ? entry.pull : null

  return pull !== null &&
    Predicate.isNumber(pull.number) &&
    Predicate.isString(pull.url) &&
    Predicate.isBoolean(pull.draft)
    ? { kind: 'pull_request', number: pull.number, url: pull.url, draft: pull.draft }
    : null
}

/** Every stack read from JSON, as this release or an earlier one kept it. */
export function sessionStacksOf(value: JsonValue | undefined): SessionStacks {
  if (value === undefined || !isJsonObject(value)) {
    return {}
  }

  return Object.fromEntries(
    Object.entries(value).flatMap(([key, raw]) => {
      if (!isJsonObject(raw)) {
        return []
      }

      const layers = (Array.isArray(raw.layers) ? raw.layers : []).flatMap((entry) => {
        const read = stackLayerOf(entry)

        return read === null ? [] : [read]
      })

      const stack: SessionRepoStack = { layers, native: nativeOf(raw.native) }

      return [[key, stack] as const]
    }),
  )
}

function nativeOf(value: JsonValue | undefined): SessionStackNative {
  if (!isJsonObject(value)) {
    return null
  }

  if (Predicate.isNumber(value.number) && Predicate.isString(value.url)) {
    return { number: value.number, url: value.url }
  }

  return Predicate.isString(value.error) ? { error: value.error } : null
}

export type SessionStackNative =
  | { readonly number: number; readonly url: string }
  | { readonly error: string }
  | null

export interface SessionRepoStack {
  readonly layers: readonly SessionStackLayer[]
  readonly native: SessionStackNative
}

/** Keyed by {@link stackKey}. */
export type SessionStacks = Readonly<Record<string, SessionRepoStack>>

export interface PendingPrPublish {
  readonly approvalId: string
  /** Agent thread that proposed the PR; published PRs link back to it. */
  readonly threadId: string | null
  readonly title: string
  readonly body: string
  readonly draft: boolean
  readonly repos: readonly string[]
  readonly repo: string | null
  /** Worktree current stack at propose time; null only when sandbox was unbound. */
  readonly stackId: number | null
  /** Worktree current layer at propose time; null only when sandbox was unbound. */
  readonly layer: number | null
  readonly parentPull: { readonly fullName: string; readonly number: number } | null
  readonly restacks: readonly number[]
  readonly status: 'awaiting_approval' | 'publishing'
  /** When a decision stops being accepted. Absent or null: never. */
  readonly expiresAt?: number | null
  /** The host's user who approved the publish. Null when the host's policy did. */
  readonly approvedBy?: string | null
  /**
   * Who the approver chose to open new pull requests as: themselves, or Shuttle (the App).
   * Absent or null: themselves when the host can act as them on GitHub, else Shuttle.
   */
  readonly openAs?: PullRequestOpener | null
}

export type { PullRequestOpener }

/** Reads a {@link PullRequestOpener} from an approval's payload. Anything else is no choice. */
export function pullRequestOpenerOf(value: JsonValue | undefined): PullRequestOpener | null {
  return value === 'you' || value === 'shuttle' ? value : null
}

export interface StackSessionSlice {
  readonly repos: readonly RepoRef[]
  readonly pendingPrPublish: PendingPrPublish | null
  readonly stacks: SessionStacks
  readonly discardedPrApprovalId: string | null
  /**
   * The latest proposal taken up. A proposal reaches the session twice, as its own event and
   * again in its mailbox wake, and the second may come after the first was decided: it is the
   * same proposal, not a new one. Absent in sessions from before this was kept.
   */
  readonly proposedPrApprovalId?: string | null
}

/** A stack's key: the repository's id, and `#<stack>` for every stack after the first. */
export function stackKey(repoId: string, stackId: number): string {
  return stackId === 1 ? repoId : `${repoId}#${stackId}`
}

/** True for a string that is neither missing nor empty. */
function isPresent(value: string | undefined | null): value is string {
  return value !== undefined && value !== null && value !== ''
}

/** `owner/name` of a repository on GitHub; undefined for none or one that is not. */
function githubNameOf(repo: RepoRef | undefined): string | undefined {
  return repo === undefined ? undefined : (githubFullName(repo) ?? undefined)
}

/** The id of the session's repository a proposal names, by id, directory or GitHub name. */
function repoIdFrom(repos: readonly RepoRef[], value: string | null | undefined): string | null {
  if (!isPresent(value)) {
    return null
  }

  return findRepo(repos, value)?.id ?? value
}

function stackIdFrom(value: number | undefined): number {
  return value !== undefined && Number.isInteger(value) && value >= 1 ? value : 1
}

export interface StackContext {
  readonly parentPull: { readonly fullName: string; readonly number: number } | null
  readonly restacks: readonly number[]
}

/** Parent PR and PRs above `layer` that a publish of `layer` will touch. */
export function stackContextForLayer(
  stack: SessionRepoStack | undefined,
  layer: number,
  fullName: string,
): StackContext {
  if (!stack) {
    return { parentPull: null, restacks: [] }
  }

  const parent = layer > 1 ? stack.layers.find((entry) => entry.layer === layer - 1) : undefined

  const parentPull = layerPull(parent)

  return {
    parentPull: parentPull ? { fullName, number: parentPull.number } : null,
    restacks: stack.layers.flatMap((entry) => {
      const pull = layerPull(entry)

      return entry.layer > layer && pull ? [pull.number] : []
    }),
  }
}

/**
 * Stamp a pending publish from `pr.proposed`. Stack and layer must come from the
 * worktree (via preparePrPublishGate); never guess from `stacks`.
 */
export function withPrProposal<S extends StackSessionSlice>(
  state: S,
  proposal: PrProposed,
  threadId: string | null,
): S {
  const { approvalId, layer = null } = proposal

  if (
    !isPresent(approvalId) ||
    state.pendingPrPublish?.approvalId === approvalId ||
    state.proposedPrApprovalId === approvalId
  ) {
    return state
  }

  const repoName = repoIdFrom(state.repos, proposal.repo ?? null) ?? state.repos[0]?.id ?? null
  const stackId = layer !== null ? stackIdFrom(proposal.stackId) : null

  const fallback: StackContext =
    isPresent(repoName) && stackId !== null && layer !== null
      ? stackContextForLayer(
          state.stacks[stackKey(repoName, stackId)],
          layer,
          githubNameOf(state.repos.find((repo) => repo.id === repoName)) ?? repoName,
        )
      : { parentPull: null, restacks: [] }

  return {
    ...state,
    proposedPrApprovalId: approvalId,
    pendingPrPublish: {
      approvalId,
      threadId,
      title: proposal.title,
      body: proposal.body,
      draft: proposal.draft,
      repos: proposal.repos,
      repo: repoName,
      stackId,
      layer,
      parentPull: proposal.parentPull ?? fallback.parentPull,
      restacks: proposal.restacks ?? fallback.restacks,
      status: 'awaiting_approval',
      expiresAt: proposal.expiresAt ?? null,
    },
  }
}

export function withPrPublishSettled<S extends StackSessionSlice>(state: S, approvalId: string): S {
  return state.pendingPrPublish !== null && state.pendingPrPublish.approvalId === approvalId
    ? { ...state, pendingPrPublish: null }
    : state
}

/** A layer a publish recorded, as the session keeps it. Null for one it did not publish. */
function publishedLayerOf(entry: PublishedLayer): SessionStackLayer | null {
  const { layer, branch, parentBranch, remoteSha, publishedTree, baseSha } = entry

  if (
    layer === 0 ||
    !isPresent(branch) ||
    !isPresent(parentBranch) ||
    !isPresent(remoteSha) ||
    !isPresent(publishedTree)
  ) {
    return null
  }

  const review: ChangeReview | null =
    entry.review?.kind === 'branch'
      ? { kind: 'branch' }
      : (entry.review ?? (entry.pull ? { kind: 'pull_request', ...entry.pull } : null))

  const read: SessionStackLayer = { layer, branch, parentBranch, remoteSha, publishedTree, review }

  return isPresent(baseSha) ? { ...read, baseSha } : read
}

export function withStackPublished<S extends StackSessionSlice>(state: S, payload: PrPublished): S {
  const { repo, stack } = payload
  const layers = (payload.layers ?? []).flatMap((entry) => publishedLayerOf(entry) ?? [])

  if (!isPresent(repo) || layers.length === 0) {
    return state
  }

  const key = stackKey(repo, stackIdFrom(payload.stackId))
  const current: SessionStackNative = state.stacks[key]?.native ?? null

  const native: SessionStackNative =
    stack === undefined
      ? current
      : 'error' in stack
        ? { error: stack.error }
        : { number: stack.number, url: stack.url }

  return {
    ...state,
    stacks: {
      ...state.stacks,
      [key]: { layers, native },
    },
  }
}

/** Narrow JSON record helper for effect payloads that carry stacks. */
export function stacksAsJson(stacks: SessionStacks): {
  readonly [key: string]: JsonValue
} {
  return jsonObject(asJson(stacks))
}
