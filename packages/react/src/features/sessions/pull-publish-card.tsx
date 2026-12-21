import { useMutation, useQuery } from '@tanstack/react-query'
import { ExternalLink, GitBranch, GitPullRequest, LoaderCircle } from 'lucide-react'
import { useId, useState } from 'react'
import { z } from 'zod'

import type { JsonObject } from '@swirls/looms/core'

import { Button } from '../../components/ui/button'
import { SegmentedControl } from '../../components/ui/segmented-control'
import { Textarea } from '../../components/ui/textarea'
import { cn } from '../../lib/cn'
import { clockTime } from '../../lib/time'
import { useNow } from '../../lib/use-now'
import { Link, useApi, useShuttleHost } from '../../shuttle'
import type { AgentIdentity } from './agents'
import { agentRole } from './agents'
import { openAsChoice, type OpenAs, type PullRequestOpeners } from './pull-request-opener'
import type { FeedItem, PublishedBranch, PublishedPull, SessionFeed } from './session-feed'
import { decideStructuredApproval } from './signals'

/** A text field of the proposal, or none when the gate's schema gave it no text default. */
const Text = z.string().optional().catch(undefined)

/** A flag of the proposal, false unless the gate's schema set it. */
const Flag = z.boolean().catch(false)

/**
 * What the session proposed to publish, as the publish gate's schema gives its fields' defaults:
 * the change's title and body, where it goes, and what it would update.
 */
const PublishProposal = z.object({
  title: Text,
  body: Text,
  repo: Text,
  parentPullLabel: Text,
  restackLabel: Text,
  existingPullLabel: Text,
  existingPullUrl: Text,
  existingPullDraft: Flag,
  existingBranch: Text,
  branchOnly: Flag,
})

type PublishProposal = z.infer<typeof PublishProposal>

function proposalOf(item: Extract<FeedItem, { kind: 'question' }>): PublishProposal {
  return PublishProposal.parse(item.defaults ?? {})
}

export interface PullPublishCardContext {
  readonly runId: string
  /** Whether the proposal is shown without the means to decide it. */
  readonly readOnly: boolean
  readonly identities: ReadonlyMap<string, AgentIdentity>
  readonly onInspect: (threadId: string, seq?: number) => void
  /** The session's feed, so a failed publish is only offered again from its latest card. */
  readonly feed?: SessionFeed
}

export function PullPublishCard({
  item,
  context,
  className,
}: {
  item: Extract<FeedItem, { kind: 'question' }>
  context: PullPublishCardContext
  className?: string
}) {
  const host = useShuttleHost()
  const identity = context.identities.get(item.threadId)
  const proposal = proposalOf(item)

  const [title, setTitle] = useState(proposal.title ?? '')
  const [body, setBody] = useState(proposal.body ?? '')
  const existing = existingPull(item)
  const existingBranchName = existingBranch(item)
  const branchOnly = isBranchOnly(item)

  // Who opens it is only a question for a pull request that does not exist yet: GitHub keeps
  // whoever opened one, and a store branch has no opener.
  const opensPull = existing === null && existingBranchName === null && !branchOnly
  const api = useApi()

  const openers = useQuery({
    ...api.sessions.pullRequestOpener.queryOptions({ input: { id: context.runId } }),
    enabled: opensPull && item.decision === undefined && !context.readOnly,
    staleTime: 60_000,
    retry: false,
  }).data

  const [picked, setPicked] = useState<OpenAs | null>(null)
  const openAs = opensPull ? openAsChoice(openers, picked) : null

  const decide = useMutation({
    mutationFn: (actionId: 'draft' | 'publish' | 'update' | 'discard') => {
      if (actionId === 'discard') {
        return decideStructuredApproval(host, context.runId, item.approvalId, {
          actionId: 'discard',
          outcome: 'reject',
        })
      }

      const fields = {
        title: title.trim() === '' ? 'Shuttle changes' : title.trim(),
        body,
        draft: actionId === 'update' ? (existing?.draft ?? true) : actionId === 'draft',
      }

      // The choice is left out when there is none to make: the session then opens it as the
      // approver if it can, and as Shuttle if not.
      const payload: JsonObject = openAs === null ? fields : { ...fields, openAs }

      return decideStructuredApproval(host, context.runId, item.approvalId, {
        actionId,
        outcome: 'approve',
        payload,
      })
    },
  })

  // A publish that failed is asked for again the way the session's PR button asks: a new card,
  // with what this one said, for someone to approve. Nothing is published without that.
  const retry = useMutation(api.sessions.pullRequest.mutationOptions())
  const repo = proposal.repo

  const tryAgain =
    context.readOnly || !isLatestPublishCard(context.feed, item.approvalId)
      ? null
      : {
          pending: retry.isPending || retry.isSuccess,
          error: retry.error?.message ?? null,
          run: () =>
            retry.mutate({
              id: context.runId,
              title: title.trim(),
              body,
              repo: repo !== undefined && repo !== '' ? repo : undefined,
            }),
        }

  // Once the session has the decision the card stays locked: the feed replaces it with the outcome.
  const pending = decide.isPending || decide.isSuccess
  const error = decide.error?.message
  const parentLabel = proposal.parentPullLabel
  const restackLabel = proposal.restackLabel

  return (
    <div className={cn('flex gap-3', className)} data-approval-id={item.approvalId}>
      <AgentAvatar identity={identity} threadId={item.threadId} />
      <div
        className={cn(
          'min-w-0 flex-1 rounded-xl border p-3',
          item.decision ? 'bg-card/40' : 'border-brand/30 bg-brand/6',
        )}
      >
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
          {branchOnly ||
          (item.publish?.status === 'published' &&
            item.publish.pulls.length === 0 &&
            (item.publish.branches?.length ?? 0) > 0) ? (
            <GitBranch
              className={cn(
                'size-3.5 shrink-0',
                !item.decision && 'text-brand',
                item.publish?.status === 'published' && 'text-status-completed',
              )}
            />
          ) : (
            <GitPullRequest
              className={cn(
                'size-3.5 shrink-0',
                !item.decision && 'text-brand',
                item.publish?.status === 'published' && 'text-status-completed',
              )}
            />
          )}
          <span className="text-foreground/90 font-medium whitespace-nowrap">
            {publishHeading(item)}
          </span>
          <span className="message-time shrink-0 whitespace-nowrap tabular-nums">
            {clockTime(item.ts)}
          </span>
          {item.decision ? null : (
            <span className="text-brand ml-auto shrink-0">Needs approval</span>
          )}
        </div>
        {item.decision ? (
          <PublishOutcome
            item={item}
            agentLabel={identity?.label ?? 'this agent'}
            onInspect={() => context.onInspect(item.threadId, item.seq)}
            tryAgain={tryAgain}
          />
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            {existing !== null ? (
              <p className="text-muted-foreground text-[11px]">
                Pushes this layer’s changes to{' '}
                {existing.url !== null ? (
                  <a
                    href={existing.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-foreground/90 font-mono underline-offset-2 hover:underline"
                  >
                    {existing.label}
                  </a>
                ) : (
                  <span className="text-foreground/90 font-mono">{existing.label}</span>
                )}
                {existing.draft ? ', which stays a draft' : ''}, and replaces its title and
                description with these.
              </p>
            ) : existingBranchName !== null ? (
              <p className="text-muted-foreground text-[11px]">
                Pushes this layer’s changes to{' '}
                <span className="text-foreground/90 font-mono">{existingBranchName}</span>.
              </p>
            ) : null}
            {parentLabel !== undefined && parentLabel !== '' ? (
              <p className="text-muted-foreground text-[11px]">
                Stacks on <span className="text-foreground/90 font-mono">{parentLabel}</span>
              </p>
            ) : null}
            {restackLabel !== undefined && restackLabel !== '' ? (
              <p className="text-muted-foreground text-[11px]">
                Will force-update{' '}
                <span className="text-foreground/90 font-mono">{restackLabel}</span>
              </p>
            ) : null}
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              disabled={context.readOnly || pending}
              className="border-input bg-background text-foreground h-9 rounded-md border px-3 text-[13px]"
              placeholder="Pull request title"
            />
            <Textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              disabled={context.readOnly || pending}
              placeholder="Summary, testing, risks…"
              className="min-h-24 resize-none text-[13px]"
            />
            {opensPull ? (
              <OpenAsChoice
                openers={openers}
                value={openAs}
                disabled={context.readOnly || pending}
                onChange={setPicked}
              />
            ) : null}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {error !== undefined && error !== '' ? (
                <span className="text-status-failed mr-auto min-w-0 text-xs break-words">
                  {error}
                </span>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={context.readOnly || pending}
                onClick={() => decide.mutate('discard')}
              >
                Discard
              </Button>
              {existing !== null || existingBranchName !== null ? (
                <Button
                  type="button"
                  variant="brand"
                  size="sm"
                  disabled={context.readOnly || pending}
                  onClick={() => decide.mutate('update')}
                >
                  Push update
                </Button>
              ) : branchOnly ? (
                <Button
                  type="button"
                  variant="brand"
                  size="sm"
                  disabled={context.readOnly || pending}
                  onClick={() => decide.mutate('publish')}
                >
                  Publish
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={context.readOnly || pending}
                    onClick={() => decide.mutate('draft')}
                  >
                    Publish as draft
                  </Button>
                  <Button
                    type="button"
                    variant="brand"
                    size="sm"
                    disabled={context.readOnly || pending}
                    onClick={() => decide.mutate('publish')}
                  >
                    Publish
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Who the pull request is opened by: the person approving it, or Shuttle. Whoever opens it is
 * who GitHub credits a squash merge to; the commits are Shuttle's either way.
 */
function OpenAsChoice({
  openers,
  value,
  disabled,
  onChange,
}: {
  openers: PullRequestOpeners | undefined
  value: OpenAs | null
  disabled: boolean
  onChange: (value: OpenAs) => void
}) {
  // Two proposals can be on screen at once, so the label's id is the card's own.
  const labelId = useId()

  if (openers === undefined) {
    return null
  }

  if (openers.you === null) {
    return openers.connectable ? (
      <p className="text-muted-foreground text-[11px]">
        Shuttle will open this pull request.{' '}
        <Link
          to={{ page: 'github' }}
          className="text-foreground/90 underline underline-offset-2 hover:no-underline"
        >
          Connect GitHub
        </Link>{' '}
        to open pull requests as yourself.
      </p>
    ) : null
  }

  const options: readonly { value: OpenAs; label: string }[] = [
    { value: 'you', label: `@${openers.you.login}` },
    { value: 'shuttle', label: 'Shuttle' },
  ]

  return (
    <div className="flex flex-wrap items-center gap-2 text-[11px]">
      <span className="text-muted-foreground" id={labelId}>
        Open as
      </span>
      <SegmentedControl
        aria-labelledby={labelId}
        size="md"
        value={value}
        onChange={onChange}
        options={options}
        disabled={disabled}
      />
      <span className="text-muted-foreground">
        {value === 'you'
          ? 'You open the pull request; Shuttle authors the commits.'
          : 'Shuttle opens the pull request and authors the commits.'}
      </span>
    </div>
  )
}

/** The pull request this card would push to, when the layer already has one. */
function existingPull(
  item: Extract<FeedItem, { kind: 'question' }>,
): { label: string; url: string | null; draft: boolean } | null {
  const proposal = proposalOf(item)
  const label = proposal.existingPullLabel

  return label !== undefined && label !== ''
    ? { label, url: proposal.existingPullUrl ?? null, draft: proposal.existingPullDraft }
    : null
}

/** The store branch this card would push to, when the layer already has one. */
function existingBranch(item: Extract<FeedItem, { kind: 'question' }>): string | null {
  const branch = proposalOf(item).existingBranch
  return branch !== undefined && branch !== '' ? branch : null
}

/** Whether this publish targets only Git-store repositories (no GitHub PRs). */
function isBranchOnly(item: Extract<FeedItem, { kind: 'question' }>): boolean {
  return proposalOf(item).branchOnly
}

function publishHeading(item: Extract<FeedItem, { kind: 'question' }>): string {
  const existing = existingPull(item)
  const existingBranchName = existingBranch(item)
  const branchOnly = isBranchOnly(item)
  const updating = existing !== null || existingBranchName !== null

  if (!item.decision) {
    if (existing !== null) {
      return `Update ${existing.label}`
    }

    if (existingBranchName !== null) {
      return `Update ${existingBranchName}`
    }

    return branchOnly ? 'Publish changes' : 'Publish pull requests'
  }

  if (item.decision.answer === null) {
    return updating
      ? 'Update discarded'
      : branchOnly
        ? 'Publish discarded'
        : 'Pull requests discarded'
  }

  if (!item.publish) {
    return updating ? 'Update approved' : 'Publish approved'
  }

  switch (item.publish.status) {
    case 'published':
      return publishedHeading(item.publish.pulls, item.publish.branches ?? [])

    case 'failed':
      if (existing !== null) {
        return `Couldn’t update ${existing.label}`
      }

      if (existingBranchName !== null) {
        return `Couldn’t update ${existingBranchName}`
      }

      return branchOnly ? 'Couldn’t publish changes' : 'Couldn’t publish pull requests'

    default: {
      const exhaustive: never = item.publish
      return exhaustive
    }
  }
}

function pullCount(n: number): string {
  return `${n} pull request${n === 1 ? '' : 's'}`
}

function branchCount(n: number): string {
  return n === 1 ? 'branch' : `${n} branches`
}

function publishedHeading(
  pulls: readonly PublishedPull[],
  branches: readonly PublishedBranch[],
): string {
  const openedPulls = pulls.filter(
    (pull) => pull.outcome !== 'updated' && pull.outcome !== 'unchanged',
  )

  const updatedPulls = pulls.filter((pull) => pull.outcome === 'updated')

  if (pulls.length > 0 && branches.length === 0) {
    if (openedPulls.length > 0 && updatedPulls.length > 0) {
      return `Opened ${pullCount(openedPulls.length)}, updated ${pullCount(updatedPulls.length)}`
    }

    if (openedPulls.length > 0) {
      return `Opened ${pullCount(openedPulls.length)}`
    }

    if (updatedPulls.length > 0) {
      return updatedPulls.length === 1
        ? `Updated #${updatedPulls[0]?.number}`
        : `Updated ${pullCount(updatedPulls.length)}`
    }

    return 'Pull requests already up to date'
  }

  const openedBranches = branches.filter(
    (branch) => branch.outcome !== 'updated' && branch.outcome !== 'unchanged',
  )

  const updatedBranches = branches.filter((branch) => branch.outcome === 'updated')

  const parts: string[] = []

  if (openedPulls.length > 0) {
    parts.push(`Opened ${pullCount(openedPulls.length)}`)
  }

  if (updatedPulls.length > 0) {
    parts.push(
      updatedPulls.length === 1
        ? `updated #${updatedPulls[0]?.number}`
        : `updated ${pullCount(updatedPulls.length)}`,
    )
  }

  if (openedBranches.length > 0) {
    parts.push(
      `${parts.length === 0 ? 'Published' : 'published'} ${branchCount(openedBranches.length)}`,
    )
  }

  if (updatedBranches.length > 0) {
    parts.push(
      `${parts.length === 0 ? 'Updated' : 'updated'} ${branchCount(updatedBranches.length)}`,
    )
  }

  if (parts.length > 0) {
    const joined = parts.join(', ')
    return joined.charAt(0).toUpperCase() + joined.slice(1)
  }

  return 'Changes already up to date'
}

/** Publishing commits and opens PRs in a few seconds; minutes of silence means no result is coming. */
const PUBLISH_STALE_MS = 5 * 60_000

function PublishPending({
  item,
  decidedAt,
}: {
  item: Extract<FeedItem, { kind: 'question' }>
  decidedAt: number
}) {
  const now = useNow(15_000)

  if (now - decidedAt > PUBLISH_STALE_MS) {
    return (
      <p className="text-muted-foreground mt-2 text-xs">
        No publish result was recorded. Ask the agent to propose publishing again.
      </p>
    )
  }

  const updating = existingPull(item) !== null || existingBranch(item) !== null

  return (
    <p className="text-muted-foreground mt-2 flex items-center gap-1.5 text-xs">
      <LoaderCircle className="size-3 animate-spin" />
      {updating
        ? 'Pushing changes…'
        : isBranchOnly(item)
          ? 'Committing and publishing changes…'
          : 'Committing changes and opening pull requests…'}
    </p>
  )
}

/** Asking for a failed publish again: null where it cannot be asked for. */
interface TryAgain {
  /** Asked, and the new card is on its way. */
  readonly pending: boolean
  readonly error: string | null
  readonly run: () => void
}

/**
 * Whether `approvalId` is the last publish card of the feed. Only that one can be asked for
 * again: a later card is either waiting already or has settled what this one could not.
 */
function isLatestPublishCard(feed: SessionFeed | undefined, approvalId: string): boolean {
  if (feed === undefined) {
    return true
  }

  const latest = feed.items.findLast(
    (entry) => entry.kind === 'question' && entry.approvalId.startsWith('pr_publish_'),
  )

  return latest?.kind === 'question' && latest.approvalId === approvalId
}

function PublishFailed({ error, tryAgain }: { error: string; tryAgain: TryAgain | null }) {
  return (
    <div className="mt-2 flex flex-col gap-2">
      <p className="text-status-failed text-xs break-words">{error}</p>
      {tryAgain === null ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={tryAgain.pending}
            onClick={tryAgain.run}
          >
            {tryAgain.pending ? <LoaderCircle className="size-3 animate-spin" /> : null}
            Try again
          </Button>
          <span className="text-muted-foreground min-w-0 text-[11px]">
            {tryAgain.error ??
              'Opens a new card to review. Nothing is published until you approve it.'}
          </span>
        </div>
      )}
    </div>
  )
}

function PublishOutcome({
  item,
  agentLabel,
  onInspect,
  tryAgain,
}: {
  item: Extract<FeedItem, { kind: 'question' }>
  agentLabel: string
  onInspect: () => void
  tryAgain: TryAgain | null
}) {
  if (item.decision?.answer === null) {
    return <p className="text-muted-foreground mt-2 text-xs">Nothing was pushed.</p>
  }

  if (!item.publish) {
    return <PublishPending item={item} decidedAt={item.decision?.ts ?? item.ts} />
  }

  if (item.publish.status === 'failed') {
    return <PublishFailed error={item.publish.error} tryAgain={tryAgain} />
  }

  const pulls = item.publish.pulls
  const branches = item.publish.branches ?? []
  const onlyBranches = pulls.length === 0 && branches.length > 0

  const allUpdated =
    pulls.every((pull) => pull.outcome === 'updated') &&
    branches.every((branch) => branch.outcome === 'updated')

  const allUnchanged =
    pulls.every((pull) => pull.outcome === 'unchanged') &&
    branches.every((branch) => branch.outcome === 'unchanged')

  // An agent proposes a pull request; who opened it is the person who approved it, or Shuttle.
  const verb = allUnchanged
    ? 'Checked'
    : allUpdated
      ? 'Updated'
      : onlyBranches
        ? 'Published'
        : 'Proposed'

  const opener = openerLabel(pulls)

  return (
    <div className="mt-2 flex flex-col gap-1">
      <ul className="-mx-1 flex flex-col">
        {pulls.map((pull) => (
          <li key={`${pull.fullName}#${pull.number}`}>
            <a
              href={pull.url}
              target="_blank"
              rel="noreferrer"
              className="hover:bg-accent/50 group flex h-8 min-w-0 items-center gap-2 rounded-md px-1 text-[13px] transition-colors duration-100"
            >
              <span className="text-muted-foreground truncate">{pull.fullName}</span>
              <span className="text-foreground shrink-0 font-mono">#{pull.number}</span>
              {pull.draft ? (
                <span className="text-muted-foreground shrink-0 rounded border border-dashed px-1 text-[10px] uppercase">
                  Draft
                </span>
              ) : null}
              <ExternalLink className="text-muted-foreground ml-auto size-3 shrink-0 opacity-0 transition-opacity duration-100 group-hover:opacity-100" />
            </a>
          </li>
        ))}
        {branches.map((branch) => (
          <li key={`${branch.label}:${branch.branch}`}>
            <div className="flex min-h-8 min-w-0 items-center gap-2 rounded-md px-1 py-1 text-[13px]">
              <span className="text-muted-foreground shrink-0 truncate">{branch.label}</span>
              <span className="text-foreground min-w-0 truncate font-mono text-[12px]">
                {branch.branch}
              </span>
              {branch.remoteSha !== '' ? (
                <span className="text-muted-foreground ml-auto shrink-0 font-mono text-[11px]">
                  {branch.remoteSha.slice(0, 7)}
                </span>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground text-[11px]">
        {verb} by{' '}
        <button
          type="button"
          onClick={onInspect}
          className="hover:text-foreground underline-offset-2 hover:underline"
        >
          {agentLabel}
        </button>
        .{opener === null ? '' : ` Opened as ${opener}.`}{' '}
        {onlyBranches
          ? 'Ready to review and merge.'
          : 'The folder’s pull request inbox links back here.'}
      </p>
    </div>
  )
}

/**
 * Who opened the pull requests a publish opened, as the card names them: `@login` for a person,
 * Shuttle for the App. Null when none was opened, GitHub's answer was not recorded, or they
 * differ.
 */
function openerLabel(pulls: readonly PublishedPull[]): string | null {
  const logins = new Set(
    pulls.flatMap((pull) => (pull.openedBy === undefined ? [] : [pull.openedBy])),
  )

  const [login] = logins

  if (logins.size !== 1 || login === undefined) {
    return null
  }

  return login.endsWith('[bot]') ? 'Shuttle' : `@${login}`
}

function AgentAvatar({ identity, threadId }: { identity?: AgentIdentity; threadId: string }) {
  const role = identity?.role ?? agentRole(undefined)
  const Icon = role.icon

  return (
    <span
      className={cn(
        'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-current/10 ring-1 ring-current/15 ring-inset',
        role.tone,
      )}
      title={threadId}
    >
      <Icon className="size-3.5" />
    </span>
  )
}
