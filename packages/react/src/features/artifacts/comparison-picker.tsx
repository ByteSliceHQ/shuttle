import { useQuery } from '@tanstack/react-query'
import {
  Check,
  CircleDashed,
  CircleDot,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
} from 'lucide-react'
import { useRef, useState, type ReactElement, type ReactNode } from 'react'

import { parseComparison } from '@shuttle/api'

import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import { RadioGroup, RadioGroupItem } from '../../components/ui/radio-group'
import { cn } from '../../lib/cn'
import { hasNode } from '../../lib/text'
import { useApi } from '../../shuttle'
import type { WorkspaceRepo } from './sandbox'
import {
  pullComparison,
  repoOfPull,
  SESSION,
  shortRef,
  shortSha,
  type RunPull,
} from './workspace-comparison'

/** A repository as people know it: its GitHub name, or "Scratch" for a folder with none linked. */
export function repoLabel(repo: WorkspaceRepo): string {
  return repo.fullName ?? 'Scratch'
}

/**
 * A branch name, shortened in the middle when it is a long one. The whole name is there on hover.
 * It gives way to an ellipsis where even the short form does not fit.
 */
function RefName({ name, className }: { name: string; className?: string }) {
  const short = shortRef(name)

  return (
    <span
      title={short === name ? undefined : name}
      className={cn('inline-block max-w-full min-w-0 truncate align-bottom', className)}
    >
      {short}
    </span>
  )
}

/** One choice in the comparison picker: a radio of the picker's group, named by its comparison. */
function Choice({
  value,
  icon,
  title,
  detail,
  aside,
  selected,
  disabled,
  onSelect,
}: {
  value: string
  icon: ReactNode
  title: ReactNode
  detail?: ReactNode
  aside?: ReactNode
  selected: boolean
  disabled?: boolean
  /** Picking the one already chosen, which the group does not report as a change. */
  onSelect: () => void
}) {
  return (
    <RadioGroupItem
      value={value}
      disabled={disabled}
      onClick={selected ? onSelect : undefined}
      className="hover:bg-accent focus-visible:bg-accent grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 rounded-md px-2 py-1.5 text-left outline-none disabled:pointer-events-none disabled:opacity-45"
    >
      <span className="text-muted-foreground flex [&_svg]:size-3.5">
        {selected ? <Check className="text-ring" /> : icon}
      </span>
      <span className="truncate text-[12.5px]">{title}</span>
      <span className="text-muted-foreground text-[11px] tabular-nums">{aside}</span>
      {hasNode(detail) ? (
        <span className="text-muted-foreground col-start-2 col-end-4 truncate text-[11px]">
          {detail}
        </span>
      ) : null}
    </RadioGroupItem>
  )
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <p className="text-muted-foreground px-2 pt-2 pb-1 text-[10.5px] font-medium tracking-wide uppercase">
      {children}
    </p>
  )
}

/** The branches to compare with, read from the sandbox when the picker opens. */
function BranchChoices({
  runId,
  repo,
  against,
  onPick,
}: {
  runId: string
  repo: WorkspaceRepo
  against: string
  onPick: (against: string) => void
}) {
  const api = useApi()
  const [query, setQuery] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  const { data, isPending, error } = useQuery(
    api.sandbox.branches.queryOptions({ input: { id: runId, repo: repo.name }, staleTime: 30_000 }),
  )

  const typed = query.trim()

  const branches = (data?.branches ?? []).filter((branch) =>
    branch.name.toLowerCase().includes(typed.toLowerCase()),
  )

  // A branch name typed in full can be compared with even when the list does not have it.
  const offerTyped =
    typed !== '' &&
    !branches.some((branch) => branch.name === typed) &&
    parseComparison(`ref:${typed}`) !== null

  return (
    <div>
      <input
        id="workspace-compare-branch"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        // The field is a tab stop of its own among the choices; Down steps into what it found.
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            listRef.current?.querySelector<HTMLElement>('[role="radio"]:not(:disabled)')?.focus()
          }
        }}
        aria-label={`Find a branch in ${repoLabel(repo)}`}
        placeholder={`Find a branch in ${repoLabel(repo)}…`}
        autoComplete="off"
        spellCheck={false}
        className="bg-background focus-visible:ring-ring/50 mx-1 mt-0.5 mb-1 h-7 w-[calc(100%-8px)] rounded-md border px-2 text-[12px] outline-none focus-visible:ring-2"
      />
      <div ref={listRef} className="max-h-48 overflow-y-auto">
        {isPending ? (
          <p className="text-muted-foreground px-2 py-1.5 text-[11.5px]">Reading branches…</p>
        ) : error ? (
          <p className="text-destructive px-2 py-1.5 text-[11.5px]">{error.message}</p>
        ) : null}
        {branches.map((branch) => (
          <Choice
            key={branch.name}
            value={`ref:${branch.name}`}
            icon={<GitBranch />}
            title={<RefName name={branch.name} className="font-mono text-[12px]" />}
            aside={
              branch.name === repo.defaultBranch ? 'default' : branch.remote ? null : 'sandbox only'
            }
            selected={against === `ref:${branch.name}`}
            onSelect={() => onPick(`ref:${branch.name}`)}
          />
        ))}
        {offerTyped ? (
          <Choice
            value={`ref:${typed}`}
            icon={<GitBranch />}
            title={`Compare with ${typed}`}
            detail="Fetched from GitHub if the sandbox does not have it"
            selected={false}
            onSelect={() => onPick(`ref:${typed}`)}
          />
        ) : !isPending && branches.length === 0 && !error ? (
          <p className="text-muted-foreground px-2 py-1.5 text-[11.5px]">No branch matches.</p>
        ) : null}
      </div>
    </div>
  )
}

/** Everything a repository's changes can be compared with, grouped by what it is. */
export function ComparisonPicker({
  runId,
  repo,
  live,
  pulls,
  onPick,
  children,
}: {
  runId: string
  repo: WorkspaceRepo
  live: boolean
  pulls: readonly RunPull[]
  onPick: (against: string) => void
  /** The button that opens it. */
  children: ReactElement
}) {
  const [open, setOpen] = useState(false)
  const against = repo.comparison?.against ?? SESSION

  const ownPulls = pulls.filter(
    (run) =>
      run.role === 'author' &&
      run.pull.state === 'open' &&
      repoOfPull([repo], run.pull) !== undefined,
  )

  const pick = (next: string) => {
    setOpen(false)
    onPick(next)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        className="w-[min(380px,calc(100vw-24px))] p-1"
        aria-label="What to compare with"
      >
        {/* Picking acts at once and closes, so the arrows only move and Enter or Space picks. */}
        <RadioGroup
          activation="manual"
          orientation="vertical"
          aria-label="Comparison"
          value={against}
          onValueChange={pick}
          className="max-h-[min(520px,70vh)] overflow-y-auto outline-none"
        >
          <Heading>This session</Heading>
          <Choice
            value={SESSION}
            icon={<CircleDot />}
            title="All changes in this session"
            detail={`Since it started from ${repo.defaultBranch}, committed or not`}
            selected={against === SESSION}
            onSelect={() => pick(SESSION)}
          />
          <Choice
            value="uncommitted"
            icon={<CircleDashed />}
            title="Uncommitted changes"
            detail="Since the last commit"
            selected={against === 'uncommitted'}
            disabled={!live}
            onSelect={() => pick('uncommitted')}
          />
          {ownPulls.length > 0 ? (
            <>
              <Heading>Pull requests</Heading>
              {ownPulls.map((run) => {
                const value = pullComparison(run, repo)

                return (
                  <Choice
                    key={run.pull.number}
                    value={value}
                    icon={<GitPullRequest />}
                    title={`#${run.pull.number} ${run.pull.title}`}
                    detail={`${shortRef(run.pull.headRef)} into ${shortRef(run.pull.baseRef)}`}
                    selected={against === value}
                    disabled={!live}
                    onSelect={() => pick(value)}
                  />
                )
              })}
            </>
          ) : null}
          {repo.commits && repo.commits.length > 0 ? (
            <>
              <Heading>Since a commit</Heading>
              {repo.commits.slice(0, 12).map((commit) => (
                <Choice
                  key={commit.sha}
                  value={`ref:${commit.sha}`}
                  icon={<GitCommitHorizontal />}
                  title={commit.subject !== '' ? commit.subject : shortSha(commit.sha)}
                  detail={shortSha(commit.sha)}
                  selected={against === `ref:${commit.sha}`}
                  disabled={!live}
                  onSelect={() => pick(`ref:${commit.sha}`)}
                />
              ))}
            </>
          ) : null}
          <Heading>Compare with a branch</Heading>
          {live ? (
            <BranchChoices runId={runId} repo={repo} against={against} onPick={pick} />
          ) : (
            <p className="text-muted-foreground px-2 pb-2 text-[11.5px] text-pretty">
              The sandbox is asleep. Send a message to wake it, then compare with any branch.
            </p>
          )}
        </RadioGroup>
      </PopoverContent>
    </Popover>
  )
}
