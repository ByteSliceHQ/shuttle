import {
  ChevronRight,
  File,
  Files as FilesIcon,
  Folder,
  FolderOpen,
  GitBranch,
  GitPullRequest,
  Moon,
  Package,
  PanelRight,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'

import {
  changeLabels,
  Files,
  quickOpenShortcut,
  useFiles,
  useFilesSource,
  type FileRowProps,
  type FilesPull,
  type FileTab,
  type WorkspaceRepo,
} from '../public'
import {
  Button,
  cn,
  EmptyState,
  Kbd,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  ScrollArea,
  SegmentedControl,
} from '../ui'
import { Comparison, ComparisonWords, PRESS } from './workspace-comparison'
import { OpenedFile, statusClass } from './workspace-file'

/**
 * Every file of a session: the pull requests, the repositories, what is compared, the file in front
 * and the list. In a narrow tab the list and the file take turns.
 */
export function Workspace() {
  const { state, error, source, sideBySide, treeShown, active, showTree } = useFiles()

  if (state === 'failed') {
    return (
      <EmptyState icon={<FilesIcon />} title="Workspace unavailable">
        {error}
      </EmptyState>
    )
  }

  if (state === 'loading') {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center text-xs">
        Loading the workspace…
      </div>
    )
  }

  return (
    <>
      <PullRequests />
      <Repositories />
      <Comparison />
      <Strays />
      <Files.QuickOpen />
      <div className="min-h-0 flex-1">
        {state === 'empty' ? (
          <EmptyState icon={<FilesIcon />} title="Nothing here yet">
            {source === 'asleep'
              ? 'The sandbox for this session is asleep and no saved copy exists yet. Send a message to wake it.'
              : 'Files appear here as agents write them.'}
          </EmptyState>
        ) : sideBySide && treeShown ? (
          <ResizablePanelGroup orientation="horizontal">
            <ResizablePanel id="file-contents" minSize={200}>
              <Contents />
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel id="file-tree" defaultSize="34" minSize={130} maxSize="60">
              <Explorer />
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : treeShown ? (
          <div className="flex h-full min-h-0 flex-col">
            {active !== null ? (
              <button
                type="button"
                onClick={() => showTree(false)}
                className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex h-8 shrink-0 items-center gap-1.5 border-b px-2.5 text-left text-[11.5px] outline-none focus-visible:ring-2 focus-visible:ring-inset"
              >
                <ChevronRight className="size-3 rotate-180" />
                <span className="truncate">Back to {active.split('/').pop()}</span>
              </button>
            ) : null}
            <div className="min-h-0 flex-1">
              <Explorer />
            </div>
          </div>
        ) : (
          <Contents />
        )}
      </div>
    </>
  )
}

/**
 * The session's pull requests, each one a button that shows what it changes. It is the first
 * thing in the tab, so a session that has opened pull requests says so before anything else.
 */
function PullRequests() {
  return (
    <Files.Pulls
      render={
        <ScrollArea
          horizontal
          vertical={false}
          barClassName="h-1.5"
          className="shrink-0 border-b"
          viewportClassName="[&>div]:flex! [&>div]:w-max [&>div]:gap-1.5 [&>div]:px-2.5 [&>div]:py-2"
        />
      }
    >
      {(pull) => <PullRequest run={pull} />}
    </Files.Pulls>
  )
}

function PullRequest({ run }: { run: FilesPull }) {
  const { repos } = useFiles()
  const { pull, shown } = run
  const stack = pull.stack

  return (
    <Files.Pull
      pull={run}
      className={cn(
        'focus-visible:ring-ring/50 text-muted-foreground grid w-[272px] shrink-0 gap-0.5 rounded-lg border px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 disabled:cursor-default',
        PRESS,
        shown
          ? 'border-route-constraint/60 bg-route-constraint/8'
          : 'hover:bg-accent/40 bg-accent/25 border-transparent',
        pull.state === 'closed' && 'opacity-70',
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <GitPullRequest aria-hidden className="text-route-constraint size-3 shrink-0" />
        <span className="text-route-constraint shrink-0 font-mono text-[11px] font-medium">
          #{pull.number}
        </span>
        <span className="text-foreground min-w-0 flex-1 truncate text-[12.5px] font-medium">
          {pull.title}
        </span>
        {stack && stack.size > 1 ? (
          <span
            className="shrink-0 text-[11px] tabular-nums"
            title={`Layer ${stack.position} of a stack of ${stack.size}`}
          >
            {stack.position}/{stack.size}
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 items-baseline gap-2">
        <PullFacts
          facts={[
            // Which repository only needs saying when there is more than one.
            ...(repos.length > 1 ? [{ label: pull.fullName.split('/').pop() ?? '' }] : []),
            ...run.facts,
          ]}
        />
        <span className="ml-auto shrink-0 text-[11px] tabular-nums">
          <span className="text-status-completed">+{pull.additions}</span>{' '}
          <span className="text-destructive">−{pull.deletions}</span>
        </span>
      </span>
    </Files.Pull>
  )
}

/**
 * A pull request's facts as one quiet line of words. Only the ones that say something is good,
 * waiting or wrong take a colour, so they are what the eye lands on.
 */
function PullFacts({ facts }: { facts: FilesPull['facts'] }) {
  return (
    <span className="flex min-w-0 flex-wrap gap-x-1.5 text-[11px]">
      {facts.map((fact, index) => (
        <span key={fact.label} title={fact.title} className="whitespace-nowrap">
          <span
            className={cn(
              fact.tone === 'good' && 'text-status-completed',
              fact.tone === 'wait' && 'text-status-waiting',
              fact.tone === 'bad' && 'text-destructive',
            )}
          >
            {fact.label}
          </span>
          {index < facts.length - 1 ? <span aria-hidden> ·</span> : null}
        </span>
      ))}
    </span>
  )
}

/**
 * The repositories in the workspace, one tab each with how many files changed and, when it is not
 * the whole session, what they are compared with. With one repository it is just its name.
 */
function Repositories() {
  const { repo } = useFiles()
  const read = useFilesSource()

  return repo === undefined ? null : (
    <div className="flex h-8 shrink-0 items-stretch border-b pr-2.5">
      <Files.Repos
        render={
          <ScrollArea
            horizontal
            vertical={false}
            barClassName="h-1"
            className="min-w-0 flex-1"
            viewportClassName="[&>div]:flex! [&>div]:h-8 [&>div]:w-max [&>div]:items-stretch [&>div]:px-1"
          />
        }
      >
        {(item) => <Repository repo={item} front={item === repo} />}
      </Files.Repos>
      <Files.Source className="text-muted-foreground ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-[11px]">
        {read?.source === 'sandbox' ? (
          <span aria-hidden className="bg-status-completed size-1.5 rounded-full" />
        ) : (
          <Moon aria-hidden className="size-3" />
        )}
        <span className="text-foreground font-medium">{read?.label}</span>
      </Files.Source>
    </div>
  )
}

function Repository({ repo, front }: { repo: WorkspaceRepo; front: boolean }) {
  const { nameComparison } = useFiles()
  const linked = repo.fullName !== null
  const Icon = linked ? GitBranch : Package
  const count = repo.changes.length
  const against = repo.comparison?.against ?? 'session'

  return (
    <Files.Repo
      repo={repo}
      className="focus-visible:ring-ring/50 text-muted-foreground hover:text-foreground data-[active]:border-foreground data-[active]:text-foreground flex items-center gap-1.5 border-b-2 border-transparent px-2 text-[11.5px] outline-none focus-visible:ring-2 focus-visible:ring-inset"
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      <span className="max-w-48 truncate">{repo.fullName ?? 'Scratch'}</span>
      <span
        className="text-muted-foreground tabular-nums"
        title={`${count} ${count === 1 ? 'file' : 'files'} listed`}
      >
        {count}
      </span>
      {/* The repository in front says what it is compared with just below. */}
      {against !== 'session' && !front ? (
        <span className="bg-ring/15 text-ring flex max-w-64 min-w-0 gap-1 rounded-full px-1.5 text-[10.5px]">
          <ComparisonWords words={nameComparison(repo)} />
        </span>
      ) : null}
    </Files.Repo>
  )
}

/** Says an agent left work outside the workspace, where nobody else can see it, and offers to move it in. */
function Strays() {
  return (
    <Files.Strays>
      {({ path, files, moveIn, moving, error }) => (
        <div className="flex shrink-0 items-start gap-2 border-b px-2.5 py-2 text-[11.5px] leading-snug">
          <TriangleAlert aria-hidden className="text-status-waiting mt-px size-3.5 shrink-0" />
          <p className="text-muted-foreground min-w-0 flex-1 text-pretty">
            <span className="text-foreground font-mono">{path}</span> was written outside the
            workspace
            {files > 0 ? ` (${files} ${files === 1 ? 'file' : 'files'})` : ''}, so it is not shown,
            saved or shared.
            {error !== null ? (
              <span role="alert" className="text-destructive">
                {' '}
                {error}
              </span>
            ) : null}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="h-6 shrink-0 px-2 text-[11px]"
            disabled={moveIn === null || moving}
            onClick={() => moveIn?.()}
          >
            {moving ? 'Moving…' : 'Move in'}
          </Button>
        </div>
      )}
    </Files.Strays>
  )
}

/** The list of files, with the search over it. */
function Explorer() {
  const { filter, setFilter, comparison } = useFiles()

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-8 shrink-0 items-center border-b">
        <Files.Search className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center gap-1.5 px-2.5 text-left text-[11.5px] outline-none focus-visible:ring-2 focus-visible:ring-inset">
          <Search className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Go to file…</span>
          <Kbd>{quickOpenShortcut()}</Kbd>
        </Files.Search>
        <SegmentedControl
          className="mr-1.5"
          label="Files to show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'changed', label: 'Changed', count: comparison?.count ?? 0 },
            { value: 'all', label: 'All' },
          ]}
        />
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <Files.Nothing className="text-muted-foreground px-3 py-4 text-[12px] leading-relaxed text-pretty" />
        <Files.Tree className="py-1.5 text-[12px]" row={Row} />
      </ScrollArea>
    </div>
  )
}

const ROW =
  'focus-visible:ring-ring/50 flex h-6 w-full items-center gap-1.5 pr-2.5 text-left outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-inset'

function Row({ node, depth, expanded, active }: FileRowProps) {
  const { status } = node

  if (node.kind === 'file') {
    return (
      <Files.Item
        className={cn(
          ROW,
          active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/50',
        )}
        // Files line up with the names of the folders beside them, past the folder chevron.
        style={{ paddingLeft: 8 + depth * 12 + 14 }}
      >
        <File className="size-3.5 shrink-0 opacity-60" />
        <span className={cn('min-w-0 flex-1 truncate', status === 'D' && 'line-through')}>
          {node.name}
        </span>
        {status !== undefined ? (
          <span
            className={cn('shrink-0 font-mono text-[10.5px]', statusClass[status])}
            title={changeLabels[status]}
          >
            {status}
          </span>
        ) : null}
      </Files.Item>
    )
  }

  const FolderIcon = expanded ? FolderOpen : Folder

  return (
    <Files.Item className={cn(ROW, 'hover:bg-accent/50')} style={{ paddingLeft: 8 + depth * 12 }}>
      <ChevronRight
        className={cn(
          'text-muted-foreground size-3 shrink-0 transition-transform duration-100',
          expanded && 'rotate-90',
        )}
      />
      <FolderIcon className="text-muted-foreground size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{node.name}</span>
      {node.changed > 0 ? (
        <span aria-hidden className="bg-status-waiting size-1.5 shrink-0 rounded-full" />
      ) : null}
    </Files.Item>
  )
}

/** The files open, and the one in front. */
function Contents() {
  return (
    <div className="bg-background flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex h-8 shrink-0 items-stretch border-b">
        <Files.Tabs
          render={
            <ScrollArea
              horizontal
              vertical={false}
              barClassName="h-1.5"
              className="min-w-0 flex-1"
              viewportClassName="[&>div]:flex! [&>div]:h-8 [&>div]:w-max [&>div]:items-stretch"
            />
          }
        >
          {(tab) => <OpenTab tab={tab} />}
        </Files.Tabs>
        <Files.ToggleTree className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 ml-auto flex w-8 shrink-0 items-center justify-center border-l outline-none focus-visible:ring-2 focus-visible:ring-inset">
          <PanelRight className="size-3.5" />
        </Files.ToggleTree>
      </div>
      <OpenedFile />
    </div>
  )
}

function OpenTab({ tab }: { tab: FileTab }) {
  const { name, folder, active } = tab

  return (
    <div
      role="presentation"
      className={cn(
        'group flex shrink-0 items-center border-r text-[11.5px]',
        active ? 'bg-accent/50 text-foreground' : 'text-muted-foreground hover:bg-accent/25',
      )}
    >
      <Files.Tab
        tab={tab}
        className="focus-visible:ring-ring/50 h-full max-w-48 truncate py-0 pr-1 pl-2.5 font-mono outline-none focus-visible:ring-2 focus-visible:ring-inset"
      >
        {name}
        {folder !== null ? <span className="text-muted-foreground"> · {folder}</span> : null}
      </Files.Tab>
      <Files.CloseTab
        tab={tab}
        className={cn(
          'hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 mr-1 flex size-4 items-center justify-center rounded-sm outline-none focus-visible:opacity-100 focus-visible:ring-2',
          active ? 'opacity-70' : 'opacity-0 group-hover:opacity-70',
        )}
      >
        <X className="size-3" />
      </Files.CloseTab>
    </div>
  )
}
