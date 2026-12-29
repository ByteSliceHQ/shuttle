import { ExternalLink, GitBranch, GitPullRequest, LoaderCircle } from 'lucide-react'
import { useId } from 'react'

import {
  Publish,
  useConversation,
  usePublishState,
  type ConversationRowProps,
  type OpenAs,
  type PublishResult,
} from '../../public'
import { Button, clockTime, cn, SegmentedControl, Textarea } from '../../ui'

/** Changes an agent asks to publish, to be put in words and approved, and then what came of it. */
export function PublishCard({
  item,
  className,
}: Pick<ConversationRowProps<'question'>, 'item' | 'className'>) {
  return (
    <Publish.Root
      item={item}
      className={cn(
        'min-w-0 flex-1 rounded-xl border p-3',
        item.decision ? 'bg-card/40' : 'border-brand/30 bg-brand/6',
        className,
      )}
    >
      <Head />
      <Publish.Proposal className="mt-3 flex flex-col gap-2">
        <Where />
        <Publish.Title
          className="border-input bg-background text-foreground h-9 rounded-md border px-3 text-[13px]"
          placeholder="Pull request title"
        />
        <Publish.Body
          render={<Textarea />}
          placeholder="Summary, testing, risks…"
          className="min-h-24 resize-none text-[13px]"
        />
        <Opener />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Publish.Error
            render={<span />}
            className="text-status-failed mr-auto min-w-0 text-xs break-words"
          />
          <Publish.Discard render={<Button variant="ghost" size="sm" />} />
          <Publish.Update render={<Button variant="brand" size="sm" />} />
          <Publish.Draft render={<Button variant="outline" size="sm" />} />
          <Publish.Publish render={<Button variant="brand" size="sm" />} />
        </div>
      </Publish.Proposal>
      <Outcome />
    </Publish.Root>
  )
}

function Head() {
  const { item, status, branchOnly, results } = usePublishState()

  const Icon =
    branchOnly || (results.length > 0 && results.every((result) => result.kind === 'branch'))
      ? GitBranch
      : GitPullRequest

  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
      <Icon
        className={cn(
          'size-3.5 shrink-0',
          status === 'proposed' && 'text-brand',
          status === 'published' && 'text-status-completed',
        )}
      />
      <Publish.Heading className="text-foreground/90 font-medium whitespace-nowrap" />
      <span className="message-time shrink-0 whitespace-nowrap tabular-nums">
        {clockTime(item.ts)}
      </span>
      {status === 'proposed' ? (
        <span className="text-brand ml-auto shrink-0">Needs approval</span>
      ) : null}
    </div>
  )
}

/** What it pushes to and over. */
function Where() {
  return (
    <>
      <Publish.Updates className="text-muted-foreground text-[11px]">
        {(updates) =>
          updates.kind === 'branch' ? (
            <>
              Pushes this layer’s changes to{' '}
              <span className="text-foreground/90 font-mono">{updates.name}</span>.
            </>
          ) : (
            <>
              Pushes this layer’s changes to{' '}
              {updates.url !== null ? (
                <a
                  href={updates.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-foreground/90 font-mono underline-offset-2 hover:underline"
                >
                  {updates.label}
                </a>
              ) : (
                <span className="text-foreground/90 font-mono">{updates.label}</span>
              )}
              {updates.draft ? ', which stays a draft' : ''}, and replaces its title and description
              with these.
            </>
          )
        }
      </Publish.Updates>
      <Publish.StacksOn className="text-muted-foreground text-[11px]">
        {(pull) => (
          <>
            Stacks on <span className="text-foreground/90 font-mono">{pull}</span>
          </>
        )}
      </Publish.StacksOn>
      <Publish.ForceUpdates className="text-muted-foreground text-[11px]">
        {(pulls) => (
          <>
            Will force-update <span className="text-foreground/90 font-mono">{pulls}</span>
          </>
        )}
      </Publish.ForceUpdates>
    </>
  )
}

/**
 * Who the pull request is opened by: the person approving it, or Shuttle. Whoever opens it is
 * who GitHub credits a squash merge to; the commits are Shuttle's either way.
 */
function Opener() {
  const { openAs, connectable, disabled } = usePublishState()
  // Two proposals can be on screen at once, so the label's id is the card's own.
  const labelId = useId()

  if (connectable) {
    return (
      <p className="text-muted-foreground text-[11px]">
        Shuttle will open this pull request.{' '}
        <Publish.ConnectGithub className="text-foreground/90 underline underline-offset-2 hover:no-underline" />{' '}
        to open pull requests as yourself.
      </p>
    )
  }

  if (openAs === null) {
    return null
  }

  const options: readonly { value: OpenAs; label: string }[] = [
    { value: 'you', label: `@${openAs.login}` },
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
        value={openAs.value}
        onChange={openAs.choose}
        options={options}
        disabled={disabled}
      />
      <span className="text-muted-foreground">
        {openAs.value === 'you'
          ? 'You open the pull request; Shuttle authors the commits.'
          : 'Shuttle opens the pull request and authors the commits.'}
      </span>
    </div>
  )
}

function Outcome() {
  const { status, again } = usePublishState()

  switch (status) {
    case 'proposed':
      return null

    case 'discarded':
      return <p className="text-muted-foreground mt-2 text-xs">Nothing was pushed.</p>

    case 'unreported':
      return <Publish.Pending className="text-muted-foreground mt-2 text-xs" />

    case 'publishing':
      return <Publishing />

    case 'failed':
      return (
        <div className="mt-2 flex flex-col gap-2">
          <Publish.Error className="text-status-failed text-xs break-words" />
          {again === null ? null : (
            <div className="flex flex-wrap items-center gap-2">
              <Publish.TryAgain render={<Button variant="outline" size="sm" />}>
                {again.pending ? <LoaderCircle className="size-3 animate-spin" /> : null}
                Try again
              </Publish.TryAgain>
              <span className="text-muted-foreground min-w-0 text-[11px]">
                {again.error ??
                  'Opens a new card to review. Nothing is published until you approve it.'}
              </span>
            </div>
          )}
        </div>
      )

    case 'published':
      return <Published />
  }
}

function Publishing() {
  const { progress } = usePublishState()

  return (
    <Publish.Pending className="text-muted-foreground mt-2 flex items-center gap-1.5 text-xs">
      <LoaderCircle className="size-3 animate-spin" />
      {progress}
    </Publish.Pending>
  )
}

function Published() {
  const { item, results } = usePublishState()
  const { identity, inspect } = useConversation()
  const onlyBranches = results.every((result) => result.kind === 'branch')

  // An agent proposes a pull request; who opened it is the person who approved it, or Shuttle.
  const verb = results.every((result) => result.outcome === 'unchanged')
    ? 'Checked'
    : results.every((result) => result.outcome === 'updated')
      ? 'Updated'
      : onlyBranches
        ? 'Published'
        : 'Proposed'

  const opener = openerLabel(results)

  return (
    <div className="mt-2 flex flex-col gap-1">
      <Publish.Results className="-mx-1 flex flex-col">
        {(result) => (
          <li>
            <Result result={result} />
          </li>
        )}
      </Publish.Results>
      <p className="text-muted-foreground text-[11px]">
        {verb} by{' '}
        <button
          type="button"
          onClick={() => inspect(item.threadId, item.seq)}
          className="hover:text-foreground underline-offset-2 hover:underline"
        >
          {identity(item.threadId, item)?.label ?? 'this agent'}
        </button>
        .{opener === null ? '' : ` Opened as ${opener}.`}{' '}
        {onlyBranches
          ? 'Ready to review and merge.'
          : 'The folder’s pull request inbox links back here.'}
      </p>
    </div>
  )
}

function Result({ result }: { result: PublishResult }) {
  return result.kind === 'pull' ? (
    <a
      href={result.url}
      target="_blank"
      rel="noreferrer"
      className="hover:bg-accent/50 group flex h-8 min-w-0 items-center gap-2 rounded-md px-1 text-[13px] transition-colors duration-100"
    >
      <span className="text-muted-foreground truncate">{result.fullName}</span>
      <span className="text-foreground shrink-0 font-mono">#{result.number}</span>
      {result.draft ? (
        <span className="text-muted-foreground shrink-0 rounded border border-dashed px-1 text-[10px] uppercase">
          Draft
        </span>
      ) : null}
      <ExternalLink className="text-muted-foreground ml-auto size-3 shrink-0 opacity-0 transition-opacity duration-100 group-hover:opacity-100" />
    </a>
  ) : (
    <div className="flex min-h-8 min-w-0 items-center gap-2 rounded-md px-1 py-1 text-[13px]">
      <span className="text-muted-foreground shrink-0 truncate">{result.label}</span>
      <span className="text-foreground min-w-0 truncate font-mono text-[12px]">
        {result.branch}
      </span>
      {result.remoteSha !== '' ? (
        <span className="text-muted-foreground ml-auto shrink-0 font-mono text-[11px]">
          {result.remoteSha.slice(0, 7)}
        </span>
      ) : null}
    </div>
  )
}

/**
 * Who opened the pull requests a publish opened, as the card names them: `@login` for a person,
 * Shuttle for the App. Null when none was opened, GitHub's answer was not recorded, or they
 * differ.
 */
function openerLabel(results: readonly PublishResult[]): string | null {
  const logins = new Set(
    results.flatMap((result) =>
      result.kind === 'pull' && result.openedBy !== undefined ? [result.openedBy] : [],
    ),
  )

  const [login] = logins

  if (logins.size !== 1 || login === undefined) {
    return null
  }

  return login.endsWith('[bot]') ? 'Shuttle' : `@${login}`
}
