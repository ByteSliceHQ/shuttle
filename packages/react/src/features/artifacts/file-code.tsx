import { File as CodeFile, EditProvider, MultiFileDiff, PatchDiff } from '@pierre/diffs/react'
import { FileCode2, FileQuestion } from 'lucide-react'
import { useMemo } from 'react'

import type { DiagnosticSeverity, FileDiagnostic } from '@shuttle/api'

import { EmptyState } from '../../components/ui/panel'
import { cn } from '../../lib/cn'
import { byLine, diagnosticCode } from './diagnostics'
import { FILE_OPTIONS, SURFACE_STYLE } from './diff-style'
import { createEditor } from './file-editor'
import { FileLoading } from './file-loading'
import { useOpenFileInside } from './open-file-inside'

const SEVERITY_CLASS: Record<DiagnosticSeverity, string> = {
  error: 'text-destructive',
  warning: 'text-status-waiting',
  info: 'text-muted-foreground',
  hint: 'text-muted-foreground',
}

/** The problems on one line, drawn under it. */
function LineProblems({ problems }: { problems: readonly FileDiagnostic[] }) {
  return (
    <div className="bg-muted/40 border-border/60 border-y px-3 py-1 font-sans text-[11px] leading-4">
      {problems.map((problem) => (
        <div
          key={`${problem.column}:${problem.code ?? ''}:${problem.message}`}
          className="flex items-baseline gap-2"
        >
          <span className={cn('shrink-0 font-medium', SEVERITY_CLASS[problem.severity])}>
            {problem.severity}
          </span>
          <span className="text-foreground min-w-0 whitespace-pre-wrap">{problem.message}</span>
          {diagnosticCode(problem) !== null ? (
            <span className="text-muted-foreground shrink-0">{diagnosticCode(problem)}</span>
          ) : null}
        </div>
      ))}
    </div>
  )
}

function NoChanges() {
  return (
    <EmptyState icon={<FileCode2 />} title="No changes">
      This file is the same as when the session started.
    </EmptyState>
  )
}

/** The text of the file in front, or its changes, drawn by Pierre's Diffs, and the editor. */
export default function FileCode({ className }: { className?: string }) {
  const { trouble, state, truncated } = useOpenFileInside()

  if (trouble !== null) {
    return (
      <EmptyState
        icon={trouble.kind === 'binary' ? <FileCode2 /> : <FileQuestion />}
        title={trouble.title}
      >
        {trouble.detail}
      </EmptyState>
    )
  }

  if (state === 'loading') {
    return <FileLoading className={className} />
  }

  return (
    <div className={cn('min-h-0 flex-1 overflow-auto', className)} style={SURFACE_STYLE}>
      <EditProvider createEditor={createEditor}>
        <Code />
      </EditProvider>
      {truncated ? (
        <p className="text-muted-foreground px-4 py-2 text-[11px]">
          This file is too large to show in full. The rest is cut off.
        </p>
      ) : null}
    </div>
  )
}

function Code() {
  const { view, file, oldFile, patch, layout, editing, diagnostics, editorOptions, typed, decide } =
    useOpenFileInside()

  const diffOptions = useMemo(() => ({ ...FILE_OPTIONS, diffStyle: layout }), [layout])

  // While reading, problems are lines under the code. The editor owns annotations during an edit.
  const fileAnnotations = useMemo(
    () =>
      editing
        ? undefined
        : [...byLine(diagnostics)].map(([lineNumber, metadata]) => ({ lineNumber, metadata })),
    [editing, diagnostics],
  )

  const diffAnnotations = useMemo(
    () =>
      [...byLine(diagnostics)].map(([lineNumber, metadata]) => ({
        side: 'additions' as const,
        lineNumber,
        metadata,
      })),
    [diagnostics],
  )

  if (view === 'file' && file) {
    return (
      <CodeFile
        file={file}
        options={FILE_OPTIONS}
        edit={editing}
        editorOptions={editorOptions}
        lineAnnotations={fileAnnotations}
        renderAnnotation={(annotation) => <LineProblems problems={annotation.metadata} />}
        onEditChange={(event) => typed(event.file.contents)}
        onEditComplete={decide}
      />
    )
  }

  if (patch !== null) {
    return patch.trim() === '' ? <NoChanges /> : <PatchDiff patch={patch} options={diffOptions} />
  }

  // The component takes a file on each side, or exactly one missing side.
  if (oldFile && file) {
    return (
      <MultiFileDiff
        oldFile={oldFile}
        newFile={file}
        options={diffOptions}
        lineAnnotations={diffAnnotations}
        renderAnnotation={(annotation) => <LineProblems problems={annotation.metadata} />}
      />
    )
  }

  if (file) {
    return (
      <MultiFileDiff
        oldFile={null}
        newFile={file}
        options={diffOptions}
        lineAnnotations={diffAnnotations}
        renderAnnotation={(annotation) => <LineProblems problems={annotation.metadata} />}
      />
    )
  }

  return oldFile ? (
    <MultiFileDiff oldFile={oldFile} newFile={null} options={diffOptions} />
  ) : (
    <NoChanges />
  )
}
