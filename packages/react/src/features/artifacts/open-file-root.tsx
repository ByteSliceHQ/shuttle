import type * as EditModule from '@pierre/diffs/edit'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'

import {
  MAX_DIAGNOSTICS_CHARS,
  type ChangeStatus,
  type FileDiagnostic,
  type SandboxFile,
} from '@shuttle/api'

import { mergeProps, useRender, type PartProps } from '../../parts/part'
import { statusOf, useApi, useShuttleHost } from '../../shuttle'
import { countLabel, settled, toMarkers } from './diagnostics'
import { loadEditor } from './file-editor'
import { useFilesInside } from './files-root'
import { invalidateWorktree, patchOf } from './sandbox'

export type FileView = 'diff' | 'file'
export type FileLayout = 'unified' | 'split'

/** How long after the last keystroke an edit is sent to the language server. */
const CHECK_AFTER_TYPING_MS = 350

/** How long to wait before asking a language server that was still starting again. */
const CHECK_AGAIN_MS = 2000

interface Current {
  readonly content: string
  readonly binary: boolean
  readonly truncated: boolean
}

/** The file as it is now. `missing` when it is gone, null until that is known. */
function currentOf(file: SandboxFile | undefined, gone: boolean): Current | 'missing' | null {
  if (gone || file?.content === null) {
    return 'missing'
  }

  return file
    ? { content: file.content, binary: Boolean(file.binary), truncated: Boolean(file.truncated) }
    : null
}

/** A language server that is still starting is asked again shortly. */
const askAgainWhileStarting = (query: { state: { data?: { status: string } } }) =>
  query.state.data?.status === 'pending' ? CHECK_AGAIN_MS : false

/** What `OpenFile`'s parts know of the file in front, for a host that writes a part of its own. */
export interface OpenFileValue {
  /** `<repository>/<path>`. */
  readonly path: string
  readonly name: string
  /** How the comparison shown has it changed, if it does. */
  readonly status: ChangeStatus | undefined
  /** `ready` once there is text to show. `failed` for a file that cannot be shown as text. */
  readonly state: 'loading' | 'failed' | 'ready'
  /** Its changes, or the whole of it. */
  readonly view: FileView
  /** Null for a file with only one of them to show, and during an edit. */
  readonly setView: ((view: FileView) => void) | null
  readonly layout: FileLayout
  /** Null while the changes are not what is shown. */
  readonly setLayout: ((layout: FileLayout) => void) | null
  readonly editing: boolean
  /** Whether the edit has changed anything not saved. */
  readonly dirty: boolean
  readonly saving: boolean
  /** Why it could not be saved, or the editor not loaded. */
  readonly error: string | null
  /** Why it cannot be edited now. Null when it can. */
  readonly blocked: string | null
  /** What the language server found, counted: "2 errors, 1 warning". */
  readonly problems: string | null
  readonly edit: () => void
  readonly save: () => void
  readonly cancel: () => void
}

/** Why there is no text to show, for the view to say. */
export interface FileTrouble {
  readonly kind: 'missing' | 'binary'
  readonly title: string
  readonly detail: string
}

/** What only the view of the file needs. */
export interface OpenFileInside extends OpenFileValue {
  readonly trouble: FileTrouble | null
  readonly file: { readonly name: string; readonly contents: string } | null
  readonly oldFile: { readonly name: string; readonly contents: string } | null
  /** The changes as a patch, where the file as it was is not known. Null where it is. */
  readonly patch: string | null
  readonly truncated: boolean
  readonly diagnostics: readonly FileDiagnostic[]
  readonly editorOptions: {
    readonly onAttach: (attached: EditModule.Editor<'file', FileDiagnostic[]>) => void
  }
  readonly typed: (text: string) => void
  /** Whether an edit that ends is kept or thrown away. */
  readonly decide: () => 'accept' | 'reject'
}

const OpenFileContext = createContext<OpenFileInside | null>(null)

export function useOpenFileInside(): OpenFileInside {
  const file = useContext(OpenFileContext)

  if (file === null) {
    throw new Error('This part must be inside <OpenFile.Root>')
  }

  return file
}

/** The file in front, inside `OpenFile.Root`: how it is shown, and editing it. */
export function useOpenFile(): OpenFileValue {
  return useOpenFileInside()
}

export interface OpenFileRootProps extends PartProps<'div', { editing: boolean }> {
  /** What to show while no file is open. Left out, nothing. */
  empty?: ReactNode
}

/**
 * The file in front of `Files.Root`: its contents, or what changed in it. It can be edited in place
 * between agents' turns; saving writes it to the workspace, and is refused if the file changed
 * underneath the edit.
 */
export function OpenFileRoot({ empty, ...props }: OpenFileRootProps) {
  const { active, fileAgainst } = useFilesInside()

  // Each file starts with its own view and edit.
  return active === null ? (
    empty
  ) : (
    <SessionFile key={`${active}\n${fileAgainst}`} path={active} against={fileAgainst} {...props} />
  )
}

function SessionFile({
  path,
  against,
  ...props
}: PartProps<'div', { editing: boolean }> & {
  path: string
  /** A `range:` comparison shows the file at a commit, not as it is now. */
  against: string
}) {
  const { runId, fileStatus: status, editBlock, setUnsaved } = useFilesInside()
  const host = useShuttleHost()
  const api = useApi()
  const name = path.split('/').pop() ?? path
  const queryClient = useQueryClient()
  const [chosenView, setChosenView] = useState<FileView>('diff')
  const [layout, setLayout] = useState<FileLayout>('unified')
  const [editing, setEditing] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [editorError, setEditorError] = useState<string | null>(null)
  const draft = useRef<string | null>(null)
  const decision = useRef<'accept' | 'reject'>('reject')
  /** The editor's unsaved text as of a moment after typing stopped. Null until something is typed. */
  const [typed, setTyped] = useState<string | null>(null)
  const typing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const editor = useRef<EditModule.Editor<'file', FileDiagnostic[]> | null>(null)

  useEffect(() => () => clearTimeout(typing.current), [])

  // A deleted file has only its changes to show, an unchanged one only itself, and an edit
  // happens on the whole file.
  const view: FileView =
    editing || status === undefined ? 'file' : status === 'D' ? 'diff' : chosenView

  // Each of these is read again whenever the tab shows the file, and whenever the session's
  // events say its files may have changed (see `ArtifactPane`).
  const atCommit = against.startsWith('range:')
  const measured = against !== 'session' ? { against } : {}

  const fileQuery = useQuery(
    api.sandbox.file.queryOptions({
      input: atCommit ? { id: runId, path, version: 'head', ...measured } : { id: runId, path },
      staleTime: 0,
      // The editor owns the text while someone is typing; reloading would pull it out from
      // under them.
      enabled: !editing,
    }),
  )

  // A deleted file is expected to be gone.
  const current = currentOf(fileQuery.data, statusOf(fileQuery.error) === 404)

  const baseQuery = useQuery(
    api.sandbox.file.queryOptions({
      input: { id: runId, path, version: 'base', ...measured },
      staleTime: 0,
      enabled: view === 'diff',
    }),
  )

  // Older saved copies do not record where the session started. Without the starting point,
  // the patch still says what changed.
  const baseUnknown = statusOf(baseQuery.error) === 404

  const patchQuery = useQuery(
    api.sandbox.diff.queryOptions({
      input: { id: runId, path, ...measured },
      staleTime: 0,
      enabled: view === 'diff' && baseUnknown,
      select: patchOf,
    }),
  )

  /** `unknown` when the session's starting point is not recorded: the patch is shown instead. */
  const base: { content: string | null } | 'unknown' | null = baseUnknown
    ? patchQuery.data === undefined
      ? null
      : 'unknown'
    : (baseQuery.data ?? null)

  const patch = patchQuery.data ?? null

  const error =
    (current === 'missing' ? null : fileQuery.error) ??
    (view === 'diff' && base === null ? (baseUnknown ? patchQuery.error : baseQuery.error) : null)

  const content = current !== null && current !== 'missing' ? current.content : null
  const checkable = content !== null && !(current !== 'missing' && current?.binary === true)

  // Ask the language server about the file: as saved while reading, as typed while editing.
  const savedCheck = useQuery(
    api.sandbox.diagnostics.saved.queryOptions({
      input: { id: runId, path },
      staleTime: 0,
      enabled: checkable && typed === null,
      refetchInterval: askAgainWhileStarting,
    }),
  )

  // Keyed on the text it is a check of. An answer is kept under the text it was for and only
  // the latest text's answer is read, so a slow answer to an earlier keystroke is never shown
  // over a later one; the request for text that has been typed over is dropped.
  const draftCheck = useQuery(
    api.sandbox.diagnostics.draft.queryOptions({
      input: { params: { id: runId }, query: { path }, body: { content: typed ?? '' } },
      enabled: checkable && editing && typed !== null && typed.length <= MAX_DIAGNOSTICS_CHARS,
      // The problems found in the text before stay until this text's are known.
      placeholderData: keepPreviousData,
      // No earlier draft is worth keeping once it has been typed over.
      gcTime: 0,
      refetchInterval: askAgainWhileStarting,
    }),
  )

  // Until the first check of an edit answers, what was found in the saved file still stands.
  const checked =
    (typed === null ? undefined : settled(draftCheck.data)) ?? settled(savedCheck.data)

  const diagnostics = useMemo(
    () => (checkable && checked?.status === 'ok' ? checked.diagnostics : []),
    [checkable, checked],
  )

  // While editing, problems are squiggles in the editor, which keeps them in place as text moves.
  const markers = useRef<EditModule.Marker[]>([])

  useEffect(() => {
    markers.current = toMarkers(diagnostics)

    if (editing) {
      editor.current?.setMarkers(markers.current)
    }
  }, [editing, diagnostics])

  const editorOptions = useMemo(
    () => ({
      onAttach: (attached: EditModule.Editor<'file', FileDiagnostic[]>) => {
        editor.current = attached
        // The editor attaches after the problems are known, so it is given them here too.
        attached.setMarkers(markers.current)
      },
    }),
    [],
  )

  const problemCount = countLabel(diagnostics)

  const file = useMemo(
    () => (content === null ? null : { name, contents: content }),
    [name, content],
  )

  const oldFile = useMemo(
    () =>
      base !== null && base !== 'unknown' && base.content !== null
        ? { name, contents: base.content }
        : null,
    [name, base],
  )

  // The cache is brought up to date here, so it happens even if the file's tab has been left by
  // the time the save answers. Leaving the editor is the save button's own business, below.
  const write = useMutation(
    api.sandbox.write.mutationOptions({
      onSuccess: (_saved, sent) => {
        // What was saved is the file now; the editor's text is kept as it is.
        queryClient.setQueryData(
          api.sandbox.file.queryKey({ input: { id: runId, path } }),
          (was) => was && { ...was, content: sent.content },
        )

        // If the last check was of this very text, it is what the saved file's check will say.
        const last = settled(draftCheck.data)

        if (last && typed === sent.content && !draftCheck.isPlaceholderData) {
          queryClient.setQueryData(
            api.sandbox.diagnostics.saved.queryKey({ input: { id: runId, path } }),
            last,
          )
        }

        // The workspace's list of changes, this file's diff and its problems follow the save.
        void invalidateWorktree(host, queryClient, runId)
      },
    }),
  )

  const saving = write.isPending
  const saveError = write.error?.message ?? editorError

  function stopEditing(outcome: 'accept' | 'reject') {
    clearTimeout(typing.current)
    decision.current = outcome
    draft.current = null
    editor.current = null
    setTyped(null)
    setEditing(false)
    setDirty(false)
    setEditorError(null)
    write.reset()
    setUnsaved(false)
  }

  function save() {
    const next = draft.current

    if (saving || editBlock !== null) {
      return
    }

    if (content === null || next === null || next === content) {
      stopEditing('reject')

      return
    }

    // `expected` is the text the edit started from: the save is refused if the file has
    // changed since, and while agents are working.
    write.mutate(
      { id: runId, path, content: next, expected: content },
      { onSuccess: () => stopEditing('accept') },
    )
  }

  const startEditing = () => {
    setEditorError(null)
    write.reset()

    void loadEditor()
      .then(() => {
        decision.current = 'reject'
        setEditing(true)
      })
      .catch(() => setEditorError('The editor could not be loaded'))
  }

  const trouble = troubleWith()

  function troubleWith(): FileTrouble | null {
    if (error !== null && (current === null || (view === 'diff' && base === null))) {
      return { kind: 'missing', title: 'Could not open file', detail: error.message }
    }

    if (current !== null && current !== 'missing' && current.binary) {
      return {
        kind: 'binary',
        title: 'Binary file',
        detail: `${name} cannot be shown as text.`,
      }
    }

    return current === 'missing' && view === 'file'
      ? {
          kind: 'missing',
          title: 'Could not open file',
          detail: `${path} is not in the session's files any more.`,
        }
      : null
  }

  const truncated = current !== null && current !== 'missing' && current.truncated

  const blocked =
    editBlock ??
    (status === 'D' ? 'Deleted files cannot be edited.' : null) ??
    (truncated ? 'This file is too large to edit here.' : null)

  const opened: OpenFileInside = {
    path,
    name,
    status,
    state:
      trouble !== null
        ? 'failed'
        : current === null || (view === 'diff' && base === null)
          ? 'loading'
          : 'ready',
    view,
    setView: editing || status === undefined || status === 'D' ? null : setChosenView,
    layout,
    setLayout: view === 'diff' ? setLayout : null,
    editing,
    dirty,
    saving,
    error: saveError,
    blocked,
    problems: problemCount,
    edit: startEditing,
    save,
    cancel: () => stopEditing('reject'),
    trouble,
    file,
    oldFile,
    patch: base === 'unknown' ? (patch ?? '') : null,
    truncated,
    diagnostics,
    editorOptions,
    typed: (text) => {
      draft.current = text

      // The language server is asked a moment after typing stops, not on every key.
      clearTimeout(typing.current)
      typing.current = setTimeout(() => setTyped(draft.current), CHECK_AFTER_TYPING_MS)

      const changed = text !== content

      if (changed !== dirty) {
        setDirty(changed)
        setUnsaved(changed)
      }
    },
    decide: () => decision.current,
  }

  return (
    <OpenFileContext value={opened}>
      <FileElement {...props} />
    </OpenFileContext>
  )
}

/** The element around the parts, which has the shortcut to save. */
function FileElement({ render, ...props }: PartProps<'div', { editing: boolean }>) {
  const { editing, save } = useOpenFile()

  return useRender({
    defaultTagName: 'div',
    render,
    state: { editing },
    props: mergeProps<'div'>(
      {
        onKeyDown: (event) => {
          if (editing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
            event.preventDefault()
            event.stopPropagation()
            save()
          }
        },
      },
      props,
    ),
  })
}
