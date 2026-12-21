import { Check, Circle, CircleDot, ListChecks, X, type LucideIcon } from 'lucide-react'

import { EmptyState } from '../../components/ui/panel'
import { cn } from '../../lib/cn'
import {
  useRunProgress,
  type PlanItem,
  type PlanItemStatus,
  type SessionPlan,
} from '../sessions/session-progress'

const marks: Record<
  PlanItemStatus,
  { icon: LucideIcon; label: string; mark: string; title: string }
> = {
  pending: {
    icon: Circle,
    label: 'To do',
    mark: 'text-muted-foreground/60',
    title: '',
  },
  in_progress: {
    icon: CircleDot,
    label: 'In progress',
    mark: 'text-brand',
    title: 'font-medium',
  },
  completed: {
    icon: Check,
    label: 'Done',
    mark: 'text-brand',
    title: 'text-muted-foreground',
  },
  cancelled: {
    icon: X,
    label: 'Dropped',
    mark: 'text-muted-foreground/60',
    title: 'text-muted-foreground line-through',
  },
}

/** How far a plan has come: its steps that are done, of those not dropped. */
export interface PlanStanding {
  readonly done: number
  readonly total: number
}

export function planStanding(items: SessionPlan['items']): PlanStanding {
  const kept = items.filter((item) => item.status !== 'cancelled')

  return { done: kept.filter((item) => item.status === 'completed').length, total: kept.length }
}

function Step({ item }: { item: PlanItem }) {
  const { icon: Icon, label, mark, title } = marks[item.status]

  return (
    <li className="flex items-start gap-3 px-4 py-3" data-status={item.status}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', mark)} aria-label={label} />
      <div className="min-w-0">
        <p className={cn('text-sm [overflow-wrap:anywhere]', title)}>{item.title}</p>
        {item.detail !== undefined && item.detail !== '' ? (
          <p className="text-muted-foreground mt-0.5 text-xs [overflow-wrap:anywhere]">
            {item.detail}
          </p>
        ) : null}
      </div>
    </li>
  )
}

/** A plan as a list: how far it has come, then its steps in order, each with where it stands. */
export function PlanList({ items }: { items: SessionPlan['items'] }) {
  if (items.length === 0) {
    return (
      <EmptyState icon={<ListChecks />} title="No plan yet">
        The session's steps are listed here once it has some.
      </EmptyState>
    )
  }

  const { done, total } = planStanding(items)

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      {total > 0 ? (
        <div className="flex items-center gap-3 px-4 pt-4 pb-2">
          <div
            role="progressbar"
            aria-label="Plan progress"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
            className="bg-muted h-1 min-w-0 flex-1 overflow-hidden rounded-full"
          >
            <div
              className="bg-brand h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none"
              style={{ width: `${(done / total) * 100}%` }}
            />
          </div>
          <span className="text-muted-foreground text-xs tabular-nums">
            {done} of {total} done
          </span>
        </div>
      ) : null}
      <ol aria-label="Plan" className="divide-y">
        {items.map((item) => (
          <Step key={item.id} item={item} />
        ))}
      </ol>
    </div>
  )
}

/** The session's plan, live: the steps its agents and its host gave it. */
export function PlanViewer({ runId }: { runId: string }) {
  return <PlanList items={useRunProgress(runId).plan.items} />
}
