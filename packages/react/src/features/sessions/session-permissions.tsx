import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ShieldCheck } from 'lucide-react'

import type { AgentPolicy } from '@shuttle/api'

import { Button } from '../../components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import { cn } from '../../lib/cn'
import { Trigger, type TriggerProps } from '../../parts/trigger'
import { useApi } from '../../shuttle'
import { useSteadySession } from './session'

const modes = [
  { mode: 'plan', label: 'Plan', detail: 'Read files and propose implementation steps.' },
  { mode: 'build', label: 'Build', detail: 'Edit files, run commands and delegate tasks.' },
  { mode: 'review', label: 'Review', detail: 'Inspect files and report issues in the changes.' },
] as const

/** What the session's agents may do, and a way to change it. */
export function SessionPermissions(trigger: TriggerProps) {
  const { runId, activity, readOnly, summary } = useSteadySession()
  const api = useApi()
  const cache = useQueryClient()

  const harness = useQuery(api.sessions.harness.get.queryOptions({ input: { id: runId } })).data
    ?.harness

  const native = harness === 'shuttle'
  const options = api.sessions.policy.get.queryOptions({ input: { id: runId } })
  const result = useQuery({ ...options, refetchInterval: 30000 })
  const policy = result.data

  const change = useMutation(
    api.sessions.policy.set.mutationOptions({
      onSuccess(saved) {
        cache.setQueryData(options.queryKey, saved)
      },
    }),
  )

  const busy = activity.activity === 'working' || activity.activity === 'needs_input'
  const disabled = readOnly || summary.finished || busy || change.isPending || result.isError
  const label = modes.find((item) => item.mode === policy?.mode)?.label ?? 'Permissions'
  const save = (next: AgentPolicy) => change.mutate({ id: runId, policy: next })

  return (
    <Popover>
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
          aria-label={`Agent permissions, ${label}`}
          title="Agent permissions"
        >
          <ShieldCheck />
          <span className={policy?.mode === 'build' ? 'hidden @lg:inline' : undefined}>
            {label}
          </span>
        </Trigger>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={12}
        className="w-80 max-w-[calc(100vw-24px)] space-y-2 p-3 text-xs"
      >
        <h2 className="font-medium">Agent permissions</h2>
        {policy ? (
          <>
            {!native ? (
              <p role="status">
                Select Shuttle in the agent picker to use Plan, Review and worker limits. Vendor
                agents can only run in Build.
              </p>
            ) : null}
            {modes.map((option) => (
              <button
                type="button"
                key={option.mode}
                aria-pressed={policy.mode === option.mode}
                disabled={
                  disabled || policy.mode === option.mode || (!native && option.mode !== 'build')
                }
                onClick={() => save({ ...policy, mode: option.mode })}
                className="hover:bg-muted aria-pressed:bg-accent block w-full rounded-md px-2 py-1.5 text-left"
              >
                <span className="font-medium">{option.label}</span>
                <span className="text-muted-foreground block">{option.detail}</span>
              </button>
            ))}
            <p className="text-muted-foreground">
              Plan and Review require the Shuttle agent. They block shell commands, edits and
              delegation. You can still edit files yourself.
            </p>
            <div className="flex items-center gap-1 border-t pt-2">
              <span className="mr-auto">Turns per Shuttle worker</span>
              {[5, 15, 30, null].map((limit) => (
                <Button
                  type="button"
                  key={limit ?? 'default'}
                  variant={policy.workerTurns === limit ? 'secondary' : 'ghost'}
                  size="xs"
                  aria-pressed={policy.workerTurns === limit}
                  disabled={
                    disabled || !native || policy.mode !== 'build' || policy.workerTurns === limit
                  }
                  onClick={() => save({ ...policy, workerTurns: limit })}
                >
                  {limit ?? 'Default'}
                </Button>
              ))}
            </div>
            <p className="text-muted-foreground">
              Applies to each worker task. Vendor agents manage their own turns.
            </p>
            {busy && !readOnly ? <p>Change permissions when the session is idle.</p> : null}
          </>
        ) : result.isPending ? (
          <p role="status">Reading permissions…</p>
        ) : null}
        {result.isError ? (
          <Button size="xs" variant="outline" onClick={() => void result.refetch()}>
            Couldn’t load permissions. Retry
          </Button>
        ) : null}
        {change.error ? (
          <p role="alert" className="text-destructive">
            {change.error.message}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
