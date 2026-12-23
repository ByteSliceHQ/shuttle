import { Tabs } from '@base-ui/react/tabs'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  createContext,
  Fragment,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useRef,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from 'react'

import type { ChangeStatus } from '@shuttle/api'
import { useProjection, useRunStore } from '@swirls/looms/react'

import { TooltipProvider } from '../components/ui/tooltip'
import { Tree } from '../components/ui/tree'
import { changeLabels } from '../features/artifacts/change-status'
import { ComparisonPicker, repoLabel } from '../features/artifacts/comparison-picker'
import { fileCount, type Word } from '../features/artifacts/comparison-words'
import { FileLoading } from '../features/artifacts/file-loading'
import { FileQuickOpen } from '../features/artifacts/file-quick-open'
import type { HistoryStop } from '../features/artifacts/files-history'
import {
  comparisonOf,
  FilesRoot,
  useFiles,
  useFilesHistory,
  useFilesInside,
  useFilesSource,
  type FilesPull,
  type FilesRootProps,
  type FileTab,
} from '../features/artifacts/files-root'
import {
  OpenFileRoot,
  useOpenFile,
  type FileLayout,
  type FileView,
} from '../features/artifacts/open-file-root'
import { invalidateWorktree, type WorkspaceRepo } from '../features/artifacts/sandbox'
import { useFreshWorktree } from '../features/artifacts/use-fresh-worktree'
import { SESSION } from '../features/artifacts/workspace-comparison'
import { worktreeRevision } from '../features/artifacts/worktree-revision'
import type { WorkspaceFilter, WorkspaceNode } from '../features/workspace/workspace-tree'
import { useApi, useShuttleHost } from '../shuttle'
import { mergeProps, useRender, type PartProps } from './part'

/**
 * Holds a session's files for the parts inside. Outside `<Shuttle.Session>` too, with
 * `<Shuttle.Provider>` above.
 */
function FilesFrame(props: FilesRootProps) {
  useFreshWorktree(props.id, useProjection(useRunStore(props.id), worktreeRevision))

  return (
    <TooltipProvider>
      <FilesRoot {...props} />
    </TooltipProvider>
  )
}

/** Words with what each is on it, so a stylesheet can set a branch or a count apart. */
function Words({ words }: { words: readonly Word[] }) {
  return words.map((word, index) => {
    // The same word may be said twice in a sentence, whose words do not move.
    const key = `${index} ${word.text}`

    switch (word.kind) {
      case 'text':
        return word.text
      case 'strong':
        return <b key={key}>{word.text}</b>
      case 'ref':
      case 'commit':
        return (
          <code key={key} data-word={word.kind} title={word.title}>
            {word.text}
          </code>
        )
    }
  })
}

/* Where the files are from */

/** Whether the files are live, a saved copy, or asleep. Nothing until they are read. */
function FilesSource({ render, ...props }: PartProps<'span', { source: string | undefined }>) {
  const source = useFilesSource()

  return useRender({
    enabled: source !== null,
    defaultTagName: 'span',
    render,
    state: { source: source?.source },
    props: mergeProps<'span'>({ title: source?.detail, children: source?.label }, props),
  })
}

/**
 * The repositories, as tabs: one is in front. The function draws each, with `Files.Repo`. It holds
 * a tab for each unless given one.
 */
function FilesRepos({
  children = (repo) => <FilesRepo repo={repo} />,
  ...props
}: Omit<ComponentProps<typeof Tabs.List>, 'children'> & {
  children?: (repo: WorkspaceRepo) => ReactNode
}) {
  const { repos, repo: front, showRepo } = useFiles()

  if (front === undefined) {
    return null
  }

  return (
    <Tabs.Root
      value={front.name}
      onValueChange={(name: string) => showRepo(name)}
      render={<Tabs.List activateOnFocus aria-label="Repositories" {...props} />}
    >
      {repos.map((repo) => (
        <Fragment key={repo.name}>{children(repo)}</Fragment>
      ))}
    </Tabs.Root>
  )
}

/** One repository's tab, by its name on GitHub. A folder with none linked is "Scratch". */
function FilesRepo({
  repo,
  children = repoLabel(repo),
  ...props
}: Omit<ComponentProps<typeof Tabs.Tab>, 'value'> & { repo: WorkspaceRepo }) {
  return (
    <Tabs.Tab {...props} value={repo.name}>
      {children}
    </Tabs.Tab>
  )
}

/* Pull requests */

/** The session's pull requests. Nothing while there are none. The function draws each. */
function FilesPulls({
  render,
  children = (pull) => <FilesPull pull={pull} />,
  ...props
}: Omit<PartProps<'div'>, 'children'> & { children?: (pull: FilesPull) => ReactNode }) {
  const { pulls } = useFiles()

  return useRender({
    enabled: pulls.length > 0,
    defaultTagName: 'div',
    render,
    props: mergeProps<'div'>(
      {
        role: 'group',
        'aria-label': 'Pull requests',
        children: pulls.map((pull) => (
          <Fragment key={`${pull.pull.fullName}#${pull.pull.number}`}>{children(pull)}</Fragment>
        )),
      },
      props,
    ),
  })
}

/** Lists what a pull request changes. Off for one whose repository is not in the workspace. */
function FilesPull({
  pull: run,
  render,
  ...props
}: PartProps<'button', { shown: boolean; state: string }> & { pull: FilesPull }) {
  const { compare } = useFiles()
  const { pull, repo, shown } = run
  const name = `${pull.fullName}#${pull.number}`

  return useRender({
    defaultTagName: 'button',
    render,
    state: { shown, state: pull.state },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-pressed': shown,
        disabled: repo === undefined,
        title:
          repo === undefined ? `${name} is not in this workspace` : `Show what ${name} changes`,
        children: `#${pull.number} ${pull.title}`,
        onClick: () => compare(comparisonOf(run), repo?.name),
      },
      props,
    ),
  })
}

/** Opens the pull request whose changes are listed, on GitHub. Nothing while none is. */
function FilesPullLink({ render, ...props }: PartProps<'a'>) {
  const pull = useFiles().comparison?.pull?.pull

  return useRender({
    enabled: pull !== undefined,
    defaultTagName: 'a',
    render,
    props: mergeProps<'a'>(
      {
        href: pull?.url,
        target: '_blank',
        rel: 'noreferrer',
        children: `Open #${pull?.number ?? ''}`,
      },
      props,
    ),
  })
}

/* What is compared */

/** What a repository's changes are compared with, in a line. The one in front, unless given one. */
function FilesComparison({
  repo: given,
  render,
  ...props
}: PartProps<'span'> & { repo?: WorkspaceRepo }) {
  const { repo: front, nameComparison } = useFiles()
  const repo = given ?? front

  return useRender({
    enabled: repo !== undefined,
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>(
      {
        children: repo === undefined ? null : <Words words={nameComparison(repo)} />,
      },
      props,
    ),
  })
}

/**
 * Opens the choice of what to compare with: the whole session, what is in no commit yet, a pull
 * request, a commit or any branch. The choice itself is whole, in Shuttle's look.
 */
function FilesCompare({ render, ...props }: PartProps<'button'>) {
  const { runId, repo, pulls, source, comparison, compare } = useFiles()

  const button = useRender({
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      { type: 'button', title: comparison?.title, children: <FilesComparison /> },
      props,
    ),
  })

  return repo === undefined ? null : (
    <ComparisonPicker
      runId={runId}
      repo={repo}
      live={source === 'sandbox'}
      pulls={pulls}
      onPick={(against) => compare(against)}
    >
      {button}
    </ComparisonPicker>
  )
}

/** Goes back to everything the session changed. Nothing while that is what is listed. */
function FilesCompareAll({ render, ...props }: PartProps<'button'>) {
  const { comparison, compare } = useFiles()

  return useRender({
    enabled: comparison !== null && comparison.against !== SESSION,
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      {
        type: 'button',
        title: 'Back to all changes in this session',
        children: 'Back to all changes',
        onClick: () => compare(SESSION),
      },
      props,
    ),
  })
}

/** How many files the comparison lists. */
function FilesCount({ render, ...props }: PartProps<'span', { measuring: boolean }>) {
  const { comparison } = useFiles()
  const measuring = comparison?.measuring === true

  return useRender({
    enabled: comparison !== null,
    defaultTagName: 'span',
    render,
    state: { measuring },
    props: mergeProps<'span'>(
      { children: measuring ? 'Measuring…' : fileCount(comparison?.count ?? 0) },
      props,
    ),
  })
}

/** A sentence saying exactly which changes are listed. Its branches and commits are `code`. */
function FilesSummary({ render, ...props }: PartProps<'p'>) {
  const { comparison } = useFiles()

  return useRender({
    enabled: comparison !== null && comparison.error === null,
    defaultTagName: 'p',
    render,
    props: mergeProps<'p'>({ children: <Words words={comparison?.sentence ?? []} /> }, props),
  })
}

/** Why the comparison could not be measured. */
function FilesCompareError({ render, ...props }: PartProps<'p'>) {
  const error = useFiles().comparison?.error ?? null

  return useRender({
    enabled: error !== null,
    defaultTagName: 'p',
    render,
    props: mergeProps<'p'>({ role: 'alert', children: error }, props),
  })
}

/** That the pull request shown has work here which is not on GitHub yet. */
function FilesUnpushed({ render, ...props }: PartProps<'p'>) {
  const { comparison } = useFiles()

  return useRender({
    enabled: comparison?.unpushed === true && comparison.error === null,
    defaultTagName: 'p',
    render,
    props: mergeProps<'p'>(
      {
        children: `Some of this is not on GitHub yet. Reviewers of #${comparison?.pull?.pull.number ?? ''} see an older version until the session pushes.`,
      },
      props,
    ),
  })
}

/**
 * Where the session started, each commit, and its work now, in order. The function draws each,
 * with `Files.Stop`. `useFilesHistory()` also has where its pull requests are on the way. Nothing
 * until the comparison is measured.
 */
function FilesHistory({
  render,
  children = (stop) => <FilesStop stop={stop} />,
  ...props
}: Omit<PartProps<'div'>, 'children'> & {
  children?: (stop: HistoryStop, index: number) => ReactNode
}) {
  const history = useFilesHistory()

  return useRender({
    enabled: history !== null,
    defaultTagName: 'div',
    render,
    props: mergeProps<'div'>(
      {
        role: 'group',
        'aria-label': 'History',
        children: history?.stops.map((stop, index) => (
          <Fragment key={stop.key}>{children(stop, index)}</Fragment>
        )),
      },
      props,
    ),
  })
}

/** Compares from one point in the session's history. */
function FilesStop({
  stop,
  render,
  ...props
}: PartProps<
  'button',
  { kind: HistoryStop['kind']; standing: HistoryStop['standing']; dirty: boolean }
> & { stop: HistoryStop }) {
  const { compare } = useFiles()

  return useRender({
    defaultTagName: 'button',
    render,
    state: { kind: stop.kind, standing: stop.standing, dirty: stop.dirty },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': stop.label,
        disabled: !stop.available,
        children: stop.name,
        onClick: () => compare(stop.against),
      },
      props,
    ),
  })
}

/* The list of files */

/** Lists the changed files, or all of them. */
function FilesFilter({
  value,
  render,
  ...props
}: PartProps<'button', { active: boolean }> & { value: WorkspaceFilter }) {
  const { filter, setFilter } = useFiles()
  const active = filter === value

  return useRender({
    defaultTagName: 'button',
    render,
    state: { active },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-pressed': active,
        children: value === 'all' ? 'All' : 'Changed',
        onClick: () => setFilter(value),
      },
      props,
    ),
  })
}

/** Why nothing is listed. */
function FilesNothing({ render, ...props }: PartProps<'p'>) {
  const { nothing } = useFiles()

  return useRender({
    enabled: nothing !== null,
    defaultTagName: 'p',
    render,
    props: mergeProps<'p'>({ children: nothing }, props),
  })
}

/** What a row of `Files.Tree` is given to draw. */
export interface FileRowProps {
  readonly node: WorkspaceNode
  /** How many folders it is inside of. */
  readonly depth: number
  /** For a folder: whether what is in it is shown. */
  readonly expanded: boolean
  /** Whether it is the file in front. */
  readonly active: boolean
}

function PlainRow({ node, depth }: FileRowProps) {
  return <FilesItem style={{ paddingInlineStart: `${depth}em` }}>{node.name}</FilesItem>
}

/**
 * The files listed, in their folders. It is one tab stop: the arrow keys walk it, open folders and
 * leave them. `row` draws each, as a `Files.Item`. For a flat list, `useFiles()` has the `repo` and
 * its `changes`, and `Files.Open` opens one.
 */
function FilesTree({
  row = PlainRow,
  ...props
}: Omit<ComponentProps<'ul'>, 'children' | 'role'> & { row?: ComponentType<FileRowProps> }) {
  const { tree, nothing } = useFiles()

  return nothing !== null ? null : (
    <Tree aria-label="Workspace files" {...props}>
      {tree.map((node) => (
        <FileNode key={node.path} node={node} depth={0} row={row} />
      ))}
    </Tree>
  )
}

const NodeContext = createContext<{ node: WorkspaceNode; depth: number } | null>(null)

function FileNode({
  node,
  depth,
  row: Row,
}: {
  node: WorkspaceNode
  depth: number
  row: ComponentType<FileRowProps>
}) {
  const { active, isExpanded } = useFiles()
  const expanded = node.kind !== 'file' && isExpanded(node.path)

  return (
    <li role="none">
      <NodeContext value={{ node, depth }}>
        <Row node={node} depth={depth} expanded={expanded} active={node.path === active} />
      </NodeContext>
      {expanded ? (
        <ul role="group">
          {node.children.map((child) => (
            <FileNode key={child.path} node={child} depth={depth + 1} row={Row} />
          ))}
        </ul>
      ) : null}
    </li>
  )
}

/** The row's button: it opens the file, or shows and hides what is in the folder. */
function FilesItem({
  render,
  ...props
}: PartProps<
  'button',
  {
    kind: WorkspaceNode['kind'] | undefined
    active: boolean
    expanded: boolean
    changed: boolean
    status: ChangeStatus | undefined
  }
>) {
  const { active: front, isExpanded, toggleFolder, open } = useFiles()
  const row = useContext(NodeContext)

  if (row === null) {
    throw new Error('Files.Item must be in a row of <Files.Tree>')
  }

  const { node, depth } = row
  const file = node.kind === 'file'
  const active = node.path === front
  const expanded = !file && isExpanded(node.path)

  return useRender({
    defaultTagName: 'button',
    render,
    state: {
      kind: node.kind,
      active,
      expanded,
      changed: node.changed > 0,
      status: node.status,
    },
    props: mergeProps<'button'>(
      {
        type: 'button',
        role: 'treeitem',
        'aria-level': depth + 1,
        'aria-expanded': file ? undefined : expanded,
        'aria-selected': file ? active : undefined,
        // Focus reaches a row through the tree, which is the tab stop.
        tabIndex: -1,
        title: node.path,
        children: node.name,
        onClick: () => (file ? open(node.path) : toggleFolder(node.path)),
      },
      props,
    ),
  })
}

/** Opens one file, from anywhere: a list of the changed ones, or a line of text. */
function FilesOpen({
  path,
  render,
  ...props
}: PartProps<'button', { active: boolean }> & {
  /** `<repository>/<path>`. */
  path: string
}) {
  const { active: front, open } = useFiles()
  const active = path === front

  return useRender({
    defaultTagName: 'button',
    render,
    state: { active },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-current': active ? 'true' : undefined,
        title: path,
        children: path.split('/').pop(),
        onClick: () => open(path),
      },
      props,
    ),
  })
}

/** How focus finds the button again once the list has been shown or hidden. */
const TOGGLE_MARK = { 'data-files-toggle': '' }

/** Shows and hides the list of files. The list itself is the page's to draw while `treeShown`. */
function FilesToggleTree({ render, ...props }: PartProps<'button', { shown: boolean }>) {
  const { treeShown, showTree } = useFiles()
  const label = treeShown ? 'Hide file tree' : 'Show file tree'

  return useRender({
    defaultTagName: 'button',
    render,
    state: { shown: treeShown },
    props: mergeProps<'button'>(
      {
        type: 'button',
        ...TOGGLE_MARK,
        'aria-label': label,
        'aria-pressed': treeShown,
        children: label,
        onClick: () => showTree(!treeShown),
      },
      props,
    ),
  })
}

/** Opens the search for a file by name. `Files.QuickOpen` is the search. */
function FilesSearch({ render, ...props }: PartProps<'button'>) {
  const { setSearching } = useFiles()

  return useRender({
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      { type: 'button', children: 'Go to file…', onClick: () => setSearching(true) },
      props,
    ),
  })
}

/** The search for a file by name, as a dialog. It is whole: place it once, anywhere inside. */
function FilesQuickOpen() {
  const { searching, setSearching, settleFocus, paths, tabs, open } = useFilesInside()

  return (
    <FileQuickOpen
      open={searching}
      onOpenChange={(next) => {
        setSearching(next)

        if (!next) {
          settleFocus(false)
        }
      }}
      paths={paths}
      recent={tabs.map((tab) => tab.path)}
      onPick={(path) => {
        open(path)
        settleFocus(true)
      }}
    />
  )
}

/* The files open */

/**
 * The files open, as tabs. Nothing while there are none. The function draws each, with `Files.Tab`
 * and `Files.CloseTab`.
 */
function FilesTabs({
  children = (tab) => <FilesTab tab={tab} />,
  ...props
}: Omit<ComponentProps<typeof Tabs.List>, 'children'> & {
  children?: (tab: FileTab) => ReactNode
}) {
  const { tabs, active } = useFiles()
  const list = useRef<HTMLDivElement>(null)

  // Keeps the file in front in view when it is picked from the tree or the search.
  useEffect(() => {
    if (active !== null) {
      list.current
        ?.querySelector('[data-files-tab][data-active]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [active])

  if (tabs.length === 0) {
    return null
  }

  return (
    <Tabs.Root
      ref={list}
      value={active}
      onValueChange={(path: string) => tabs.find((tab) => tab.path === path)?.show()}
      render={<Tabs.List activateOnFocus aria-label="Open files" {...props} />}
    >
      {tabs.map((tab) => (
        <Fragment key={tab.path}>{children(tab)}</Fragment>
      ))}
    </Tabs.Root>
  )
}

/** One open file's tab. Delete on it closes the file. */
function FilesTab({
  tab,
  children = tab.name,
  onKeyDown,
  ...props
}: Omit<ComponentProps<typeof Tabs.Tab>, 'value'> & { tab: FileTab }) {
  const { settleFocus } = useFilesInside()
  const { path, status } = tab

  return (
    <Tabs.Tab
      data-files-tab=""
      data-status={status}
      title={path}
      aria-keyshortcuts="Delete"
      {...props}
      value={path}
      onKeyDown={(event) => {
        onKeyDown?.(event)

        if (event.defaultPrevented || (event.key !== 'Delete' && event.key !== 'Backspace')) {
          return
        }

        event.preventDefault()
        tab.close()
        settleFocus(true)
      }}
    >
      {children}
    </Tabs.Tab>
  )
}

/** Closes one open file. Delete on its tab does the same, so it is no tab stop of its own. */
function FilesCloseTab({
  tab,
  render,
  ...props
}: PartProps<'button', { active: boolean }> & { tab: FileTab }) {
  return useRender({
    defaultTagName: 'button',
    render,
    state: { active: tab.active },
    props: mergeProps<'button'>(
      {
        type: 'button',
        tabIndex: -1,
        'aria-label': `Close ${tab.name}`,
        children: 'Close',
        onClick: tab.close,
      },
      props,
    ),
  })
}

/* Work left outside the workspace */

/** Files an agent wrote where nobody else can see them, and the means to move them in. */
export interface Stray {
  readonly path: string
  readonly files: number
  /** Null where the session is only watched. */
  readonly moveIn: (() => void) | null
  readonly moving: boolean
  readonly error: string | null
}

/** What was written outside the workspace, so is not shown, saved or shared. The function draws each. */
function FilesStrays({ children }: { children: (stray: Stray) => ReactNode }) {
  const { strays } = useFilesInside()

  return strays.map(({ path, files }) => (
    <FilesStray key={path} path={path} files={files} draw={children} />
  ))
}

function FilesStray({
  path,
  files,
  draw,
}: {
  path: string
  files: number
  draw: (stray: Stray) => ReactNode
}) {
  const { runId, readOnly } = useFiles()
  const host = useShuttleHost()
  const queryClient = useQueryClient()

  // What was moved in shows up among the workspace's files, and what is said of it here goes.
  const { mutate, isPending, error } = useMutation(
    useApi().sandbox.adopt.mutationOptions({
      onSuccess: () => invalidateWorktree(host, queryClient, runId),
    }),
  )

  return draw({
    path,
    files,
    moveIn: readOnly ? null : () => mutate({ id: runId, path }),
    moving: isPending,
    error: error?.message ?? null,
  })
}

/**
 * A session's files in parts: the repositories, its pull requests, what is compared, the list and
 * the files open. The file in front is `OpenFile`'s. Only what `Compare` opens and `QuickOpen` are
 * whole.
 */
export const Files = {
  Root: FilesFrame,
  Source: FilesSource,
  Repos: FilesRepos,
  Repo: FilesRepo,
  Pulls: FilesPulls,
  Pull: FilesPull,
  PullLink: FilesPullLink,
  Comparison: FilesComparison,
  Compare: FilesCompare,
  CompareAll: FilesCompareAll,
  CompareError: FilesCompareError,
  Count: FilesCount,
  Summary: FilesSummary,
  Unpushed: FilesUnpushed,
  History: FilesHistory,
  Stop: FilesStop,
  Filter: FilesFilter,
  Nothing: FilesNothing,
  Tree: FilesTree,
  Item: FilesItem,
  Open: FilesOpen,
  ToggleTree: FilesToggleTree,
  Search: FilesSearch,
  QuickOpen: FilesQuickOpen,
  Tabs: FilesTabs,
  Tab: FilesTab,
  CloseTab: FilesCloseTab,
  Strays: FilesStrays,
}

/* The file in front */

const FileCode = lazy(() => import('../features/artifacts/file-code'))

/** How the comparison has the file changed: "Modified". Nothing for a file that is not. */
function OpenFileStatus({
  render,
  ...props
}: PartProps<'span', { status: ChangeStatus | undefined }>) {
  const { status } = useOpenFile()

  return useRender({
    enabled: status !== undefined,
    defaultTagName: 'span',
    render,
    state: { status },
    props: mergeProps<'span'>(
      { children: status === undefined ? null : changeLabels[status] },
      props,
    ),
  })
}

/**
 * How an edit stands, what went wrong with it, or why the file cannot be edited now. Nothing for a
 * file that can be.
 */
function OpenFileNote({ render, ...props }: PartProps<'span', { kind: string | undefined }>) {
  const { editing, dirty, error, blocked, state } = useOpenFile()

  const kind =
    error !== null
      ? 'error'
      : editing
        ? 'editing'
        : blocked !== null && state === 'ready'
          ? 'blocked'
          : undefined

  const said = error ?? (editing ? (dirty ? 'Unsaved changes' : 'Editing') : blocked)

  return useRender({
    enabled: kind !== undefined,
    defaultTagName: 'span',
    render,
    state: { kind },
    props: mergeProps<'span'>(
      {
        role: kind === 'error' ? 'alert' : kind === 'editing' ? 'status' : undefined,
        title: said ?? undefined,
        children: said,
      },
      props,
    ),
  })
}

/** What the language server found wrong, counted. Nothing while it has found nothing. */
function OpenFileProblems({ render, ...props }: PartProps<'span'>) {
  const { problems } = useOpenFile()

  return useRender({
    enabled: problems !== null,
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>({ role: 'status', children: problems }, props),
  })
}

/** Shows what changed in the file, or the whole of it. Nothing for a file with only one to show. */
function OpenFileView({
  value,
  render,
  ...props
}: PartProps<'button', { active: boolean }> & { value: FileView }) {
  const { view, setView } = useOpenFile()
  const active = view === value

  return useRender({
    enabled: setView !== null,
    defaultTagName: 'button',
    render,
    state: { active },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-pressed': active,
        children: value === 'diff' ? 'Changes' : 'File',
        onClick: () => setView?.(value),
      },
      props,
    ),
  })
}

/** Puts the file as it was beside it, or in one column with it. Nothing while no changes are shown. */
function OpenFileLayout({
  value,
  render,
  ...props
}: PartProps<'button', { active: boolean }> & { value: FileLayout }) {
  const { layout, setLayout } = useOpenFile()
  const active = layout === value

  return useRender({
    enabled: setLayout !== null,
    defaultTagName: 'button',
    render,
    state: { active },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-pressed': active,
        children: value === 'split' ? 'Split' : 'Unified',
        onClick: () => setLayout?.(value),
      },
      props,
    ),
  })
}

/** Begins an edit in place. Nothing where the file cannot be edited now: `Note` says why. */
function OpenFileEdit({ render, ...props }: PartProps<'button'>) {
  const { state, editing, blocked, edit } = useOpenFile()

  return useRender({
    enabled: state === 'ready' && !editing && blocked === null,
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>({ type: 'button', children: 'Edit', onClick: edit }, props),
  })
}

/** Writes the edit to the workspace. ⌘S (Ctrl+S) does the same. Nothing outside an edit. */
function OpenFileSave({ render, ...props }: PartProps<'button', { saving: boolean }>) {
  const { editing, saving, blocked, save } = useOpenFile()

  return useRender({
    enabled: editing,
    defaultTagName: 'button',
    render,
    state: { saving },
    props: mergeProps<'button'>(
      {
        type: 'button',
        disabled: saving || blocked !== null,
        title: blocked ?? undefined,
        children: saving ? 'Saving…' : 'Save',
        onClick: save,
      },
      props,
    ),
  })
}

/** Ends the edit and throws it away. Nothing outside an edit. */
function OpenFileCancel({ render, ...props }: PartProps<'button'>) {
  const { editing, saving, cancel } = useOpenFile()

  return useRender({
    enabled: editing,
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      { type: 'button', disabled: saving, children: 'Cancel', onClick: cancel },
      props,
    ),
  })
}

/** The text of the file, or its changes, and the editor. It is whole. */
function OpenFileCode({ className }: { className?: string }) {
  return (
    <Suspense fallback={<FileLoading className={className} />}>
      <FileCode className={className} />
    </Suspense>
  )
}

/**
 * The file in front of `Files`, in parts: how it is shown, and editing it. Only `Code` is whole:
 * the text, its changes, and the editor.
 */
export const OpenFile = {
  Root: OpenFileRoot,
  Status: OpenFileStatus,
  Note: OpenFileNote,
  Problems: OpenFileProblems,
  View: OpenFileView,
  Layout: OpenFileLayout,
  Edit: OpenFileEdit,
  Save: OpenFileSave,
  Cancel: OpenFileCancel,
  Code: OpenFileCode,
}
