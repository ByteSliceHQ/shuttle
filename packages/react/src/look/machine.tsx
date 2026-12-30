import { useRef } from 'react'

import { Machine, useMachineState } from '../public'
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui'

/** The person's own cloud machine and the way to delete it. Not there for someone with none. */
export function CloudMachine({ className }: { readonly className?: string }) {
  return (
    <Machine.Root className={cn('flex flex-col gap-3', className)}>
      <h2 className="text-sm font-medium">Cloud machine</h2>
      <div className="bg-card flex flex-col gap-3 rounded-xl border px-4 py-3">
        <DeleteRow />
        <Machine.Outcome className="text-muted-foreground data-[status=failed]:text-status-failed data-[status=unknown]:text-status-failed text-xs leading-relaxed text-pretty wrap-anywhere" />
        <Machine.Unsaved className="flex flex-col divide-y rounded-lg border">
          {(work) => (
            <li className="flex min-w-0 flex-col gap-0.5 px-3 py-2 text-xs">
              <Machine.UnsavedName
                work={work}
                className="text-foreground truncate font-medium [a&]:hover:underline"
              />
              <span className="text-muted-foreground wrap-anywhere">{work.why}</span>
            </li>
          )}
        </Machine.Unsaved>
        <Machine.NextStep className="text-muted-foreground text-xs leading-relaxed text-pretty" />
      </div>
    </Machine.Root>
  )
}

function DeleteRow() {
  const { standing, confirming, ask, cancel } = useMachineState()
  const opener = useRef<HTMLButtonElement>(null)

  if (standing.status === 'deleted' || standing.status === 'unknown') {
    return null
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-muted-foreground min-w-0 flex-1 basis-64 text-xs leading-relaxed text-pretty">
        Your sessions in the cloud run on a machine of your own. It keeps its disk until you delete
        it, and a new one is made the next time you need one.
      </p>
      <Machine.Delete render={<Button ref={opener} variant="outline" size="sm" />} />
      <Dialog open={confirming} onOpenChange={(open) => (open ? ask() : cancel())}>
        <DialogContent
          role="alertdialog"
          className="max-w-md"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            opener.current?.focus()
          }}
        >
          <DialogHeader>
            <DialogTitle>Delete your cloud machine?</DialogTitle>
            <DialogDescription asChild>
              <Machine.Losses className="flex list-disc flex-col gap-1.5 pt-1 pl-4" />
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Machine.Cancel render={<Button variant="ghost" size="sm" />} />
            <Machine.ConfirmDelete render={<Button variant="destructive" size="sm" />} />
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
