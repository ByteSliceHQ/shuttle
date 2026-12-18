import { useQuery } from '@tanstack/react-query'
import { ArrowRight, BookOpen, FileText, LoaderCircle } from 'lucide-react'
import { useMemo, useState } from 'react'

import type { PlaybookLesson } from '@shuttle/api'

import { Markdown } from '../../components/markdown'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { EmptyState } from '../../components/ui/panel'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '../../components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs'
import { shortId } from '../../lib/cn'
import { fullDateTime, relativeTime } from '../../lib/time'
import { useNow } from '../../lib/use-now'
import { Link, useShuttleHost } from '../../shuttle'
import { playbookQuery } from '../playbook/playbook-query'
import type { PlaybookLessonRef, SessionFeed } from './session-feed'

type ContextTab = 'goal' | 'playbook'

/** The playbook as it is now, which says more about each lesson than the session recorded. */
type LivePlaybook =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; lessons: ReadonlyMap<string, PlaybookLesson> }
  | { state: 'failed'; error: string }

function isContextTab(value: string): value is ContextTab {
  return value === 'goal' || value === 'playbook'
}

function lessonCountLabel(count: number): string {
  return count === 1 ? '1 lesson' : `${count} lessons`
}

/**
 * The goal the agents are working to, as one chip under the composer. Its sheet also holds the
 * playbook lessons the session started with.
 */
export function SessionContextButtons({ feed }: { feed: SessionFeed }) {
  const host = useShuttleHost()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<ContextTab>('goal')
  const { goal } = feed
  const lessons = feed.playbook.lessons

  // Read only once the playbook tab is showing lessons to say more about.
  const playbook = useQuery({
    ...playbookQuery(host),
    enabled: open && tab === 'playbook' && lessons.length > 0,
  })

  const liveLessons = useMemo(
    () => new Map((playbook.data?.playbook.lessons ?? []).map((lesson) => [lesson.id, lesson])),
    [playbook.data],
  )

  const live: LivePlaybook = playbook.data
    ? { state: 'ready', lessons: liveLessons }
    : playbook.isFetching
      ? { state: 'loading' }
      : playbook.error
        ? { state: 'failed', error: playbook.error.message }
        : { state: 'idle' }

  function show(next: ContextTab) {
    setTab(next)
    setOpen(true)
  }

  if (!goal) {
    return null
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => show('goal')}
        title="Goal"
        aria-label={
          lessons.length > 0
            ? `Goal, with ${lessonCountLabel(lessons.length)} from the playbook`
            : 'Goal'
        }
      >
        <FileText />
        {/* Icon only where the composer is narrow, so the row under it stays on one line. */}
        <span className="hidden @md:inline">Goal</span>
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent>
          <Tabs
            value={tab}
            onValueChange={(value) => {
              if (isContextTab(value)) {
                show(value)
              }
            }}
            className="min-h-0 flex-1 gap-0"
          >
            <div className="border-b px-5 pt-5 pb-4">
              <SheetTitle className="pr-8">Session context</SheetTitle>
              <SheetDescription className="mt-1 pr-8">
                What the session's agents were told to work to.
              </SheetDescription>
              <TabsList className="mt-4">
                <TabsTrigger value="goal">
                  <FileText />
                  Goal
                </TabsTrigger>
                <TabsTrigger value="playbook">
                  <BookOpen />
                  Playbook
                  <span className="text-muted-foreground font-mono text-[10px] tabular-nums">
                    {lessons.length}
                  </span>
                </TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="goal" className="overflow-y-auto overscroll-contain">
              <Goal text={goal.text} ts={goal.ts} />
            </TabsContent>
            <TabsContent value="playbook" className="overflow-y-auto overscroll-contain">
              <PlaybookLessons
                version={feed.playbook.version}
                lessons={lessons}
                live={live}
                onRetry={() => void playbook.refetch()}
              />
            </TabsContent>
          </Tabs>
        </SheetContent>
      </Sheet>
    </>
  )
}

function Goal({ text, ts }: { text: string; ts: number }) {
  const now = useNow()

  return (
    <section className="p-5">
      <div className="flex items-center gap-1.5 text-[11px]">
        <span className="text-foreground font-medium">Goal</span>
        <span className="text-muted-foreground/60">·</span>
        <time
          className="text-muted-foreground"
          dateTime={new Date(ts).toISOString()}
          title={fullDateTime(ts)}
        >
          {relativeTime(ts, now)}
        </time>
      </div>
      <p
        dir="auto"
        className="bg-card mt-2 rounded-xl border p-4 text-[13px] leading-relaxed wrap-anywhere whitespace-pre-wrap"
      >
        {text}
      </p>
    </section>
  )
}

function PlaybookLessons({
  version,
  lessons,
  live,
  onRetry,
}: {
  version: number
  lessons: readonly PlaybookLessonRef[]
  live: LivePlaybook
  onRetry: () => void
}) {
  if (lessons.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 p-5">
        <EmptyState icon={<BookOpen />} title="No lessons loaded" className="h-auto">
          This session started from an empty playbook. When sessions go idle, the reflector proposes
          lessons, and approved ones ship with the next session.
        </EmptyState>
        <OpenPlaybookLink />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 p-5">
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <span>
          {lessonCountLabel(lessons.length)} from playbook{' '}
          <span className="font-mono tabular-nums">v{version}</span>, loaded when this session
          started.
        </span>
        {live.state === 'loading' ? (
          <LoaderCircle aria-label="Loading lesson details" className="size-3 animate-spin" />
        ) : null}
      </div>
      {live.state === 'failed' ? (
        <p className="text-status-failed text-xs">
          Couldn’t load lesson details. {live.error}{' '}
          <button type="button" className="underline underline-offset-2" onClick={onRetry}>
            Retry
          </button>
        </p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {lessons.map((lesson) => (
          <LessonCard
            key={lesson.id}
            lesson={lesson}
            detail={live.state === 'ready' ? (live.lessons.get(lesson.id) ?? null) : undefined}
          />
        ))}
      </ul>
      <OpenPlaybookLink />
    </div>
  )
}

function LessonCard({
  lesson,
  detail,
}: {
  lesson: PlaybookLessonRef
  /** `null` once the live playbook loads without this lesson, i.e. it was retired since. */
  detail: PlaybookLesson | null | undefined
}) {
  const scope = lesson.scope ?? detail?.scope
  const hasScope = scope !== undefined && scope !== ''
  const retired = detail === null
  const sources = evidenceByRun(detail?.evidence ?? [])

  return (
    <li className="bg-card/60 rounded-xl border p-3.5">
      <Markdown text={lesson.text} className="text-[13px] leading-relaxed wrap-anywhere" />
      {hasScope || retired || sources.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {hasScope ? <Badge variant="outline">{scope}</Badge> : null}
          {retired ? (
            <Badge
              variant="outline"
              className="text-status-waiting"
              title="No longer in the active playbook"
            >
              Retired since
            </Badge>
          ) : null}
          {sources.length > 0 ? (
            <span className="text-muted-foreground ml-auto flex flex-wrap items-center justify-end gap-1.5 text-[11px]">
              Learned from
              {sources.map(({ runId, seqs }) => (
                <Link
                  key={runId}
                  to={{ page: 'session', sessionId: runId }}
                  className="hover:text-foreground hover:bg-accent inline-flex h-5 items-center gap-1 rounded-full border px-2 transition-colors duration-100"
                  title={`${runId}\nEvents ${seqs.map((seq) => `#${seq}`).join(', ')}`}
                >
                  <span className="font-mono text-[10px]">{shortId(runId)}</span>
                  {seqs.length > 1 ? (
                    <span className="text-muted-foreground/70 text-[10px] tabular-nums">
                      ×{seqs.length}
                    </span>
                  ) : null}
                </Link>
              ))}
            </span>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

function evidenceByRun(evidence: PlaybookLesson['evidence']): { runId: string; seqs: number[] }[] {
  const byRun = new Map<string, number[]>()

  for (const item of evidence) {
    byRun.set(item.runId, [...(byRun.get(item.runId) ?? []), item.seq])
  }

  return [...byRun].map(([runId, seqs]) => ({ runId, seqs: seqs.toSorted((a, b) => a - b) }))
}

function OpenPlaybookLink() {
  return (
    <Button variant="ghost" size="sm" className="self-start" asChild>
      <Link to={{ page: 'playbook' }}>
        Open playbook
        <ArrowRight />
      </Link>
    </Button>
  )
}
