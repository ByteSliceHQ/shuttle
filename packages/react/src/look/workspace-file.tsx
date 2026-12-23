import { File, Pencil } from 'lucide-react'

import { OpenFile, useOpenFile } from '../public'
import { Button, cn, EmptyState, SegmentedControl } from '../ui'

/** The colour a change is told in. */
export const statusClass = {
  A: 'text-status-completed',
  M: 'text-status-waiting',
  D: 'text-destructive',
} as const

/** The file in front, under a line that says how it stands and how to show or edit it. */
export function OpenedFile() {
  return (
    <OpenFile.Root
      className="flex min-h-0 flex-1 flex-col"
      empty={
        <div className="min-h-0 flex-1">
          <EmptyState icon={<File />} title="No file open">
            Pick a file from the tree to read it here.
          </EmptyState>
        </div>
      }
    >
      <FileBar />
      <OpenFile.Code />
    </OpenFile.Root>
  )
}

function FileBar() {
  const { state, status, view, setView, layout, setLayout, editing } = useOpenFile()

  return state !== 'ready' ? null : (
    <div className="flex h-7 shrink-0 items-center gap-2 border-b px-2.5 text-[11px]">
      <OpenFile.Status
        className={cn('shrink-0 font-medium', status !== undefined && statusClass[status])}
      />
      <OpenFile.Note className="text-muted-foreground data-[kind=error]:text-destructive min-w-0 truncate" />
      <OpenFile.Problems className="text-destructive shrink-0" />
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        <OpenFile.Cancel
          render={<Button variant="ghost" size="sm" className="h-5 px-1.5 text-[11px]" />}
        />
        <OpenFile.Save render={<Button size="sm" className="h-5 px-2 text-[11px]" />} />
        {setLayout !== null && !editing ? (
          <SegmentedControl
            label="Layout"
            value={layout}
            onChange={setLayout}
            options={[
              { value: 'unified', label: 'Unified' },
              { value: 'split', label: 'Split' },
            ]}
          />
        ) : null}
        {setView !== null ? (
          <SegmentedControl
            label="Show"
            value={view}
            onChange={setView}
            options={[
              { value: 'diff', label: 'Changes' },
              { value: 'file', label: 'File' },
            ]}
          />
        ) : null}
        <OpenFile.Edit
          render={<Button variant="ghost" size="sm" className="h-5 px-1.5 text-[11px]" />}
        >
          <Pencil />
          Edit
        </OpenFile.Edit>
      </span>
    </div>
  )
}
