import { useQuery } from '@tanstack/react-query'
import { Check, Copy, Files, GitBranch, GitCompareArrows, RefreshCw, Terminal } from 'lucide-react'
import { useState } from 'react'

import { Button } from '../../components/ui/button'
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import { cn } from '../../lib/cn'
import { hasText } from '../../lib/text'
import { fullDateTime } from '../../lib/time'
import { worktreeRoot } from '../../lib/worktree'
import { Trigger, type TriggerProps } from '../../parts/trigger'
import { useApi } from '../../shuttle'
import { useSteadySession } from './session'
import { SessionCheckpoints } from './session-checkpoints'

/** The session's actual checkout, read only when opened; inspecting it never starts a sandbox. */
export function SessionWorktree(trigger: TriggerProps) {
  const api = useApi()

  const { runId, status, artifactTypes, openArtifact, workbench, readOnly, summary } =
    useSteadySession()

  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const working = status === 'working' || status === 'running'

  const workspace = useQuery({
    ...api.sandbox.workspace.queryOptions({ input: { id: runId } }),
    enabled: open,
    refetchOnMount: 'always',
    refetchInterval: open && working ? 5000 : false,
  })

  const data = workspace.data
  const root = worktreeRoot(runId)

  const actions = [
    { kind: 'files', label: 'Workspace', icon: Files },
    { kind: 'changes', label: 'Changes', icon: GitCompareArrows },
    { kind: 'terminal', label: 'Terminal', icon: Terminal },
  ] as const

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        setCopied(false)
        setCopyError(false)
      }}
    >
      <PopoverTrigger asChild>
        <Trigger
          {...trigger}
          own={
            <Button
              variant="ghost"
              size="sm"
              className={cn('data-[state=open]:bg-accent', trigger.className)}
            />
          }
          aria-label="Session worktree"
        >
          <GitBranch />
          <span className="hidden @lg:inline">Worktree</span>
        </Trigger>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="w-96 max-w-[calc(100vw-24px)]">
        <div className="flex items-center gap-2 border-b px-3 py-2.5">
          <GitBranch className="text-muted-foreground size-3.5" />
          <h2 className="flex-1 text-[12px] font-medium">Session worktree</h2>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Refresh worktree"
            disabled={workspace.isFetching}
            onClick={() => {
              void workspace.refetch()
            }}
          >
            <RefreshCw className={workspace.isFetching ? 'animate-spin' : undefined} />
          </Button>
        </div>
        <div className="max-h-80 overflow-y-auto overscroll-contain">
          {workspace.isPending ? (
            <p role="status" className="text-muted-foreground px-3 py-4 text-[12px]">
              Reading worktree…
            </p>
          ) : null}
          {workspace.error ? (
            <p role="alert" className="text-destructive px-3 py-3 text-[12px]">
              Couldn’t read the worktree. {workspace.error.message}
            </p>
          ) : null}
          {data?.source === 'saved' ? (
            <p className="text-muted-foreground border-b px-3 py-2 text-[11px]">
              Saved work{data.savedAt == null ? '' : ` · ${fullDateTime(data.savedAt)}`}. The
              sandbox is asleep.
            </p>
          ) : data?.source === 'asleep' ? (
            <p className="text-muted-foreground px-3 py-4 text-[12px]">
              The sandbox is asleep and has no saved worktree yet. Send a message to resume work.
            </p>
          ) : null}
          {data?.repos.map((repo) => (
            <div key={repo.name} className="space-y-1.5 border-b px-3 py-3 last:border-b-0">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="min-w-0 truncate font-medium" title={repo.fullName ?? repo.name}>
                  {repo.fullName ?? repo.name}
                </span>
                <span
                  className="text-muted-foreground shrink-0 text-[11px] tabular-nums"
                  title={repo.comparison?.error ?? 'Compared with the start of this session'}
                >
                  {hasText(repo.comparison?.error)
                    ? 'Changes unavailable'
                    : `${repo.changes.length} changed ${repo.changes.length === 1 ? 'file' : 'files'}`}
                </span>
              </div>
              <div className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
                <GitBranch className="size-3 shrink-0" />
                <span className="min-w-0 truncate font-mono" title={repo.head?.branch ?? undefined}>
                  {repo.head == null ? 'Branch unavailable' : (repo.head.branch ?? 'Detached HEAD')}
                </span>
                {repo.head == null ? null : (
                  <span className="ml-auto shrink-0 font-mono">{repo.head.sha.slice(0, 8)}</span>
                )}
              </div>
              {repo.dirty === undefined ? null : (
                <p className="text-muted-foreground text-[11px]">
                  {repo.dirty ? 'Uncommitted changes' : 'Working tree clean'}
                </p>
              )}
              <code
                className="text-muted-foreground block truncate text-[10px]"
                title={`${root}/${repo.name}`}
              >
                {root}/{repo.name}
              </code>
              {workbench === true &&
              !readOnly &&
              !summary.finished &&
              data.source === 'sandbox' &&
              repo.head != null ? (
                <SessionCheckpoints repo={repo.name} />
              ) : null}
            </div>
          ))}
          {data?.source === 'sandbox' && data.repos.length === 0 ? (
            <p className="text-muted-foreground px-3 py-4 text-[12px]">
              No worktree has been created yet.
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-1 border-t p-1.5">
          {actions
            .filter((action) => artifactTypes.some((type) => type.kind === action.kind))
            .map(({ kind, label, icon: Icon }) => (
              <PopoverClose asChild key={kind}>
                <Button variant="ghost" size="xs" onClick={() => openArtifact(kind)}>
                  <Icon />
                  {label}
                </Button>
              </PopoverClose>
            ))}
          <Button
            variant="ghost"
            size="icon-xs"
            className="ml-auto"
            aria-label={copied ? 'Worktree path copied' : 'Copy worktree path'}
            title={copied ? 'Copied' : 'Copy worktree path'}
            onClick={() => {
              if (!window.isSecureContext || !('clipboard' in navigator)) {
                setCopyError(true)
                return
              }

              void navigator.clipboard
                .writeText(root)
                .then(() => {
                  setCopied(true)
                  setCopyError(false)
                })
                .catch(() => setCopyError(true))
            }}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        </div>
        {copyError ? (
          <p role="alert" className="text-destructive px-3 pb-2 text-[11px]">
            Couldn’t copy the path. {root}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
