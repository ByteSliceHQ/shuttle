import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import type { ChangeStatus, SandboxWorkspace } from '@shuttle/api'
import { useProjection, useRunStore } from '@swirls/looms/react'

import { hasText } from '../../lib/text'
import { fullDateTime, relativeTime } from '../../lib/time'
import { useNow } from '../../lib/use-now'
import { useWidthBucket } from '../../lib/use-width-bucket'
import { worktreeRoot } from '../../lib/worktree'
import { mergeProps, useRender, type PartProps } from '../../parts/part'
import { useApi, useOrgPeople, useTenant } from '../../shuttle'
import { pullInbox, usePullsRunId } from '../pulls/pulls'
import {
  changeAt,
  changeCount,
  initiallyExpanded,
  workspaceFiles,
  workspaceTree,
  type WorkspaceFilter,
  type WorkspaceNode,
} from '../workspace/workspace-tree'
import { comparisonName, comparisonSentence, type Word } from './comparison-words'
import { filesHistory, type FilesHistory } from './files-history'
import { pullFacts, type PullFact } from './pull-facts'
import type { WorkspaceRepo } from './sandbox'
import {
  comparisonTitle,
  pullComparison,
  pullShown,
  pullSync,
  repoOfPull,
  runPulls,
  SESSION,
  type RunPull,
} from './workspace-comparison'
import { focusAfterTree, type FocusOrigin, type FocusTarget } from './workspace-focus'
import {
  keepCompare,
  keepOpenFiles,
  readCompare,
  readOpenFiles,
  withClosed,
  withOpened,
  type CompareState,
  type OpenFiles,
} from './workspace-storage'

const POLL_MS = 4_000

/** A saved copy only changes when the session works again, so it is checked less often. */
const SAVED_POLL_MS = 15_000

/** Where each place focus can go after the tree is shown or hidden is found. The parts are marked. */
const FOCUS_TARGETS: Record<FocusTarget, string> = {
  toggle: '[data-files-toggle]',
  tab: '[data-files-tab][data-active]',
  tree: '[role="tree"]',
}

/** Focuses the first of `targets` that is on screen. */
function focusFirst(container: HTMLElement, targets: readonly FocusTarget[]) {
  for (const target of targets) {
    const element = container.querySelector<HTMLElement>(FOCUS_TARGETS[target])

    if (element !== null) {
      element.focus()

      return
    }
  }
}

/** Below this width the list and the file take turns instead of standing side by side. */
const SIDE_BY_SIDE = 420

/** How recent a search request must be for files that have just appeared to act on it. */
const SEARCH_REQUEST_FRESH_MS = 1_500

const NO_REPOS: readonly WorkspaceRepo[] = []

/** The repository a workspace path such as `web/src/app.ts` is in. */
function repoOfPath(path: string): string {
  return path.split('/')[0] ?? path
}

/** A file as the workspace names it: without the session's worktree, where the path has it. */
function worktreePath(runId: string, path: string): string {
  const root = `${worktreeRoot(runId)}/`

  return path.startsWith(root) ? path.slice(root.length) : path
}

/** One of the files open, as a tab says it. */
export interface FileTab {
  /** `<repository>/<path>`. */
  readonly path: string
  readonly name: string
  /** The folder it is in, where another file open has the same name. */
  readonly folder: string | null
  readonly active: boolean
  /** How the comparison shown has it changed, if it does. */
  readonly status: ChangeStatus | undefined
  /** Brings it to the front, or closes it. An unsaved edit is asked about first. */
  readonly show: () => void
  readonly close: () => void
}

/** A pull request of the session's, and what there is to say of it. */
export interface FilesPull extends RunPull {
  readonly facts: readonly PullFact[]
  /** Whether what it changes is what is listed. */
  readonly shown: boolean
  /** The repository it is from. Undefined for one that is not in the workspace. */
  readonly repo: WorkspaceRepo | undefined
}

/** What the files listed as changed are compared with. */
export interface FilesComparison {
  /** `session`, `uncommitted`, `ref:<ref>` or `range:<base>...<head>`. */
  readonly against: string
  /** Its name in a line. */
  readonly title: string
  /** The sentence that says exactly what is listed. */
  readonly sentence: readonly Word[]
  /** The pull request whose changes these are. */
  readonly pull: RunPull | undefined
  /** How many files it has changed. */
  readonly count: number
  /** Whether one just picked is still being measured. */
  readonly measuring: boolean
  readonly error: string | null
  /** Whether that pull request has work the session has not pushed. */
  readonly unpushed: boolean
}

/** What `Files`' parts know of a session's files, for a host that writes a part of its own. */
export interface FilesValue {
  readonly runId: string
  readonly readOnly: boolean
  /** `empty` while there is not a file, `failed` when they could not be read at all. */
  readonly state: 'loading' | 'failed' | 'empty' | 'ready'
  readonly error: string | null
  /** Whether they are read from the session's sandbox as it runs, from a saved copy, or neither. */
  readonly source: SandboxWorkspace['source'] | null

  readonly repos: readonly WorkspaceRepo[]
  /** The repository in front, whose files are listed. */
  readonly repo: WorkspaceRepo | undefined
  readonly showRepo: (name: string) => void
  /** Every pull request the session opened or reviews. */
  readonly pulls: readonly FilesPull[]
  /** What the repository in front is compared with. Null while there is none. */
  readonly comparison: FilesComparison | null
  /** What a repository is compared with, in words that say what each is. */
  readonly nameComparison: (repo: WorkspaceRepo) => readonly Word[]
  /** Compares a repository with something else: the one in front, unless named. */
  readonly compare: (against: string, repo?: string) => void

  /** Whether every file is listed, or the ones changed. */
  readonly filter: WorkspaceFilter
  readonly setFilter: (filter: WorkspaceFilter) => void
  /** The files listed, in their folders. */
  readonly tree: readonly WorkspaceNode[]
  /** Why nothing is listed. Null while something is. */
  readonly nothing: string | null
  readonly isExpanded: (folder: string) => boolean
  readonly toggleFolder: (folder: string) => void

  /** The files open, and the one in front. Each is `<repository>/<path>`. */
  readonly tabs: readonly FileTab[]
  readonly active: string | null
  /** Opens a file, or brings it to the front. An unsaved edit is asked about first. */
  readonly open: (path: string) => void

  /** Whether the list of files is shown, and whether there is room for it beside a file. */
  readonly treeShown: boolean
  readonly showTree: (shown: boolean) => void
  readonly sideBySide: boolean
  readonly searching: boolean
  readonly setSearching: (searching: boolean) => void
}

/** What only Shuttle's own parts need. */
export interface FilesInside extends FilesValue {
  readonly paths: readonly string[]
  readonly strays: SandboxWorkspace['strays']
  readonly workspace: SandboxWorkspace | undefined
  /** Puts focus back in here once what had it is gone: on the file in front, or where it was. */
  readonly settleFocus: (onFile: boolean) => void
  /** What the file in front is compared with, and how that has it changed. */
  readonly fileAgainst: string
  readonly fileStatus: ChangeStatus | undefined
  readonly editBlock: string | null
  readonly setUnsaved: (unsaved: boolean) => void
}

const FilesContext = createContext<FilesInside | null>(null)

export function useFilesInside(): FilesInside {
  const files = useContext(FilesContext)

  if (files === null) {
    throw new Error('This part must be inside <Files.Root>')
  }

  return files
}

/** A session's files, inside `Files.Root`: the repositories, what changed, and what is open. */
export function useFiles(): FilesValue {
  return useFilesInside()
}

export interface FilesRootProps extends PartProps<'div', { status: FilesValue['state'] }> {
  /** The session's run. */
  id: string
  /**
   * A file to open, and the next when it changes: `<repository>/<path>`, or its whole path in the
   * session's sandbox, as agents name it.
   */
  file?: string | undefined
  /** Changed each time `file` is asked for, to bring it back once the person has opened another. */
  fileToken?: number | undefined
  /** What to list to begin with. Left out, the changes when there are any. */
  filter?: WorkspaceFilter | undefined
  /** When going to a file was last asked for from outside, in milliseconds. */
  searchToken?: number | undefined
  /** The width, in pixels, from which the list has room beside a file. Left out, 420. */
  sideBySideFrom?: number | undefined
  /** Shows the files without the means to change them. */
  readOnly?: boolean | undefined
}

/**
 * A session's files: each repository's, which of them it changed and compared with what, and the
 * ones open. It reads the same with no repository, one or several, and whoever's sandbox the work
 * is in. The parts inside stand in any order and need not all be there.
 */
export function FilesRoot(props: FilesRootProps) {
  // What is open and compared is about one session.
  return <SessionFiles key={props.id} {...props} />
}

function SessionFiles({
  id: runId,
  file: asked,
  fileToken = 0,
  filter: initialFilter,
  searchToken = 0,
  sideBySideFrom = SIDE_BY_SIDE,
  readOnly = false,
  render,
  ...props
}: FilesRootProps) {
  const api = useApi()
  const file = asked === undefined ? undefined : worktreePath(runId, asked)

  const [compared, setCompared] = useState<CompareState>(() => {
    const stored = readCompare(runId)

    return hasText(file) ? { ...stored, repo: repoOfPath(file) } : stored
  })

  useEffect(() => keepCompare(runId, compared), [runId, compared])

  // The workspace is read again every few seconds while the window is in front, and at once when a
  // save, a stray moved in, or the session's events say its files changed. Each repository is
  // measured as it is compared here; what was shown stays while a new comparison is measured.
  const against = Object.keys(compared.against).length > 0 ? compared.against : undefined

  const {
    data: workspace,
    error,
    isPlaceholderData,
  } = useQuery(
    api.sandbox.workspace.queryOptions({
      input: against ? { id: runId, against } : { id: runId },
      staleTime: 0,
      placeholderData: keepPreviousData,
      refetchInterval: (query) =>
        query.state.data && query.state.data.source !== 'sandbox' ? SAVED_POLL_MS : POLL_MS,
    }),
  )

  const inbox = useProjection(useRunStore(usePullsRunId()), pullInbox)
  const pulls = useMemo(() => runPulls(inbox, runId), [inbox, runId])

  const [filter, setFilter] = useState<WorkspaceFilter | null>(initialFilter ?? null)
  const [expanded, setExpanded] = useState<ReadonlySet<string> | null>(null)
  const [unsaved, setUnsaved] = useState(false)

  const [opened, setOpened] = useState<OpenFiles>(() => {
    const stored = readOpenFiles(runId)

    return hasText(file) ? withOpened(stored, file) : stored
  })

  useEffect(() => keepOpenFiles(runId, opened), [runId, opened])

  // The host may name another file later. An edit not saved keeps its place: the file is among
  // the ones open, and not in front.
  const [seen, setSeen] = useState({ file, fileToken })

  if (seen.file !== file || seen.fileToken !== fileToken) {
    setSeen({ file, fileToken })

    if (hasText(file)) {
      setOpened((current) => {
        const next = withOpened(current, file)

        return unsaved ? { ...next, active: current.active } : next
      })

      if (!unsaved) {
        setCompared((current) => ({ ...current, repo: repoOfPath(file) }))
      }
    }
  }

  const [treeShown, setTreeShown] = useState(true)
  // Where the keyboard was when the tree was last shown or hidden, if it was in here.
  const focusOrigin = useRef<FocusOrigin | null>(null)
  const rootRef = useRef<HTMLElement | null>(null)
  const searchOpener = useRef<HTMLElement | null>(null)
  const [searching, setSearching] = useState(false)

  // The search opens when it is asked for from outside: on a new request, or when these files were
  // only just put on the page by one.
  const [seenSearch, setSeenSearch] = useState(() =>
    Date.now() - searchToken < SEARCH_REQUEST_FRESH_MS ? 0 : searchToken,
  )

  if (seenSearch !== searchToken) {
    setSeenSearch(searchToken)
    setSearching(true)
  }

  const widths = useMemo(() => [sideBySideFrom], [sideBySideFrom])
  const [containerRef, bucket] = useWidthBucket(widths)
  const sideBySide = bucket > 0

  const setRoot = useCallback(
    (node: HTMLElement | null) => {
      rootRef.current = node
      containerRef(node)
    },
    [containerRef],
  )

  const repos = workspace?.repos ?? NO_REPOS

  // The repository in front: the one picked, else the first with changes, else the first.
  const repo =
    repos.find((item) => item.name === compared.repo) ??
    repos.find((item) => item.changes.length > 0) ??
    repos[0]

  // Starts on what the session has done when it has done anything, and on everything otherwise.
  const listed: WorkspaceFilter = filter ?? (changeCount(repos) > 0 ? 'changed' : 'all')
  const tree = useMemo(() => workspaceTree(repo ? [repo] : [], listed), [repo, listed])
  const paths = useMemo(() => workspaceFiles(repos), [repos])
  const folders = expanded ?? initiallyExpanded(tree)

  // What had focus when the search opened, read before the dialog takes it.
  useLayoutEffect(() => {
    if (searching) {
      searchOpener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null
    }
  }, [searching])

  // Showing or hiding the tree may take away what had focus, which drops it to the page. Put it
  // back somewhere that follows from what was done, unless focus was never in here (a file picked
  // from the search, say) or survived the change.
  useLayoutEffect(() => {
    const origin = focusOrigin.current
    const container = rootRef.current

    focusOrigin.current = null

    if (origin === null || container === null || container.contains(document.activeElement)) {
      return
    }

    focusFirst(container, focusAfterTree(origin, { treeShown, sideBySide }))
  }, [treeShown, sideBySide])

  const showRepo = (name: string) => {
    setCompared((current) => ({ ...current, repo: name }))
    setExpanded(null)
  }

  const showTree = (next: boolean) => {
    if (next === treeShown) {
      return
    }

    const focused = document.activeElement

    focusOrigin.current =
      focused !== null && rootRef.current?.contains(focused) === true
        ? focused.closest(FOCUS_TARGETS.toggle) === null
          ? 'elsewhere'
          : 'toggle'
        : null

    setTreeShown(next)
  }

  // An edit in progress is not thrown away by moving to another file without being asked.
  const leaving = (go: () => void) => {
    if (!unsaved || window.confirm('Discard your unsaved edit to this file?')) {
      setUnsaved(false)
      go()
    }
  }

  const { active } = opened

  const open = (path: string) => {
    const go = () => {
      setOpened((current) => withOpened(current, path))

      // A file from another repository brings that repository to the front.
      if (repo && repoOfPath(path) !== repo.name) {
        showRepo(repoOfPath(path))
      }

      // With room for only one of them, picking a file moves to it.
      if (!sideBySide) {
        showTree(false)
      }
    }

    if (path === active) {
      go()
    } else {
      leaving(go)
    }
  }

  const close = (path: string) => {
    const go = () => setOpened((current) => withClosed(current, path))

    if (path === active) {
      leaving(go)
    } else {
      go()
    }
  }

  const names = opened.paths.map((path) => path.split('/').pop() ?? path)
  const repoAgainst = repo?.comparison?.against ?? SESSION
  const pull = repo === undefined ? undefined : pullShown(repoAgainst, pulls, repo)

  // The comparison of the repository the open file is in.
  const fileAgainst = hasText(active)
    ? (repos.find((item) => item.name === repoOfPath(active))?.comparison?.against ?? SESSION)
    : SESSION

  const state =
    workspace === undefined
      ? error === null
        ? 'loading'
        : 'failed'
      : paths.length === 0 && changeCount(repos) === 0
        ? 'empty'
        : 'ready'

  const files: FilesInside = {
    runId,
    readOnly,
    state,
    error: error?.message ?? null,
    source: workspace?.source ?? null,
    repos,
    repo,
    showRepo,
    pulls: pulls.map((run) => {
      const from = repoOfPull(repos, run.pull)

      return {
        ...run,
        repo: from,
        facts: pullFacts(run, from),
        shown: from !== undefined && pull?.pull.number === run.pull.number,
      }
    }),
    comparison:
      repo === undefined
        ? null
        : {
            against: repoAgainst,
            title: comparisonTitle(repoAgainst, repo, pulls),
            sentence: comparisonSentence(repo, pull),
            pull,
            count: repo.changes.length,
            measuring: isPlaceholderData,
            error: hasText(repo.comparison?.error) ? repo.comparison.error : null,
            unpushed: pull !== undefined && pullSync(pull.pull, repo) === 'unpushed',
          },
    nameComparison: (item) => comparisonName(item.comparison?.against ?? SESSION, item, pulls),
    compare: (next, name = repo?.name) => {
      if (name === undefined) {
        return
      }

      setCompared((current) => {
        const { [name]: _previous, ...rest } = current.against

        return { repo: name, against: next === SESSION ? rest : { ...rest, [name]: next } }
      })

      // What is listed changes, so the tree opens afresh on it.
      setExpanded(null)
      setFilter('changed')
    },
    filter: listed,
    setFilter: (next) => {
      setFilter(next)
      setExpanded(null)
    },
    // The repository in front is said elsewhere, so the tree starts inside it.
    tree: tree[0]?.children ?? [],
    nothing: whyNothing(repo, listed, tree[0]),
    isExpanded: (folder) => folders.has(folder),
    toggleFolder: (folder) => {
      const next = new Set(folders)

      if (!next.delete(folder)) {
        next.add(folder)
      }

      setExpanded(next)
    },
    tabs: opened.paths.map((path, index) => {
      const name = names[index] ?? path
      const twin = names.indexOf(name) !== names.lastIndexOf(name)

      return {
        path,
        name,
        folder: twin ? (path.split('/').slice(-2, -1)[0] ?? null) : null,
        active: path === active,
        status: changeAt(repos, path),
        show: () => leaving(() => setOpened((current) => ({ ...current, active: path }))),
        close: () => close(path),
      }
    }),
    active,
    open,
    treeShown,
    showTree,
    sideBySide,
    searching,
    setSearching,
    paths,
    strays: workspace?.strays ?? [],
    workspace,
    // The search has no button of its own to hand focus back to, and neither has a tab that was
    // closed from the keyboard. Focus would drop to the page.
    settleFocus: (onFile) => {
      const root = rootRef.current
      const opener = searchOpener.current

      // A frame later, once the dialog or the closed tab has let go of focus.
      requestAnimationFrame(() => {
        if (root === null || document.activeElement !== document.body) {
          return
        }

        if (!onFile && opener !== null && opener.isConnected) {
          opener.focus()
        } else {
          focusFirst(root, ['tab', 'toggle', 'tree'])
        }
      })
    },
    fileAgainst,
    fileStatus: hasText(active) ? changeAt(repos, active) : undefined,
    editBlock: readOnly
      ? 'You are watching this session. Editing requires write access.'
      : workspace?.source !== 'sandbox'
        ? 'A saved copy cannot be edited. Send a message to wake the sandbox.'
        : fileAgainst.startsWith('range:')
          ? 'This shows the file at a commit. Go back to all changes to edit it.'
          : workspace.working === true
            ? 'Agents are working. Edit once they have finished.'
            : null,
    setUnsaved,
  }

  const element = useRender({
    defaultTagName: 'div',
    render,
    state: { status: state },
    ref: setRoot,
    props: mergeProps<'div'>({}, props),
  })

  return <FilesContext value={files}>{element}</FilesContext>
}

function whyNothing(
  repo: WorkspaceRepo | undefined,
  filter: WorkspaceFilter,
  root: WorkspaceNode | undefined,
): string | null {
  const listed = root?.children.length ?? 0

  if (listed > 0 && (filter === 'all' || (repo?.changes.length ?? 0) > 0)) {
    return null
  }

  if (filter === 'all') {
    return 'No files yet. They appear here as agents write them.'
  }

  if (hasText(repo?.comparison?.error)) {
    return 'Nothing to list until the comparison can be measured.'
  }

  return (repo?.comparison?.against ?? SESSION) === SESSION
    ? 'Nothing has changed since the session started.'
    : 'Nothing differs in this comparison.'
}

/** Where the files are read from, in a word or two and in a sentence. */
export interface FilesSource {
  readonly source: SandboxWorkspace['source']
  readonly label: string
  readonly detail: string
}

/** Whether the files are live, and whose sandbox they are in. Null until they are read. */
export function useFilesSource(): FilesSource | null {
  const { workspace } = useFilesInside()
  const now = useNow()
  const me = useTenant().user.id
  const people = useOrgPeople()

  if (workspace === undefined) {
    return null
  }

  const { source, savedAt } = workspace

  switch (source) {
    case 'saved': {
      const saved = savedAt !== null && savedAt !== undefined

      return {
        source,
        label: saved ? `Saved ${relativeTime(savedAt, now)}` : 'Saved copy',
        detail: `The sandbox is asleep. This is the work as it was last saved${saved ? `, ${fullDateTime(savedAt)}` : ''}.`,
      }
    }

    case 'asleep':
      return {
        source,
        label: 'Asleep',
        detail: 'The sandbox is asleep and nothing has been saved yet.',
      }

    case 'sandbox': {
      const { holderId } = workspace

      if (!hasText(holderId) || holderId === me) {
        return {
          source,
          label: 'Live',
          detail: 'Read live from the sandbox the session is working in.',
        }
      }

      const holder = people.get(holderId) ?? 'a teammate'

      return {
        source,
        label: `Live · ${holder}`,
        detail: `Read live from ${holder}'s sandbox, where the session is working.`,
      }
    }
  }
}

/** The history of the repository in front, as stops to compare from. Null until it is measured. */
export function useFilesHistory(): FilesHistory | null {
  const { repo, pulls, source } = useFilesInside()
  const now = useNow()

  return repo?.comparison === undefined
    ? null
    : filesHistory(repo, pulls, { live: source === 'sandbox', now })
}

/** The comparison that shows what a pull request changes. */
export function comparisonOf({ role, pull, repo }: FilesPull): string {
  return pullComparison({ role, pull }, repo)
}
