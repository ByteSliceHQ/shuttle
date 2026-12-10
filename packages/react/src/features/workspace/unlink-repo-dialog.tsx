import { LoaderCircle } from 'lucide-react'

import type { RepoRef } from '@shuttle/core/repo-ref'

import { Button } from '../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'

/**
 * Asks before a repository's last link is taken away, which deletes Shuttle's copy of it and the
 * work sessions saved there. A host shows it when `unlinkDeletesSavedWork` says so; any other
 * unlink loses nothing and needs no asking. Where the viewer is not `allowed`, it says who is and
 * offers no way to go on.
 */
export function UnlinkRepoDialog({
  repo,
  allowed,
  pending,
  error,
  onCancel,
  onConfirm,
}: {
  repo: Pick<RepoRef, 'label'>
  /** Whether the viewer may: deleting what sessions saved is an owner's or admin's to do. */
  allowed: boolean
  pending: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onCancel()
        }
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">Unlink {repo.label}?</DialogTitle>
          <DialogDescription>
            No other folder links this repository, so Shuttle deletes its copy of it.
          </DialogDescription>
        </DialogHeader>

        <ul className="text-muted-foreground flex list-disc flex-col gap-1.5 pl-4 text-xs leading-relaxed">
          <li>
            Work that sessions saved to that copy is deleted with it. Anything already pushed to
            GitHub is not affected.
          </li>
          <li>
            A session that is still running keeps the files in its sandbox, but can no longer save
            them or move to another machine.
          </li>
        </ul>

        {allowed ? null : (
          <p className="text-xs leading-relaxed">
            Only an owner or admin of this organization can unlink it.
          </p>
        )}

        {error !== null ? (
          <p className="text-status-failed text-xs wrap-anywhere">{error}</p>
        ) : null}

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {allowed ? 'Cancel' : 'Close'}
          </Button>
          {allowed ? (
            <Button variant="destructive" size="sm" disabled={pending} onClick={onConfirm}>
              {pending ? <LoaderCircle className="animate-spin" /> : null}
              Unlink
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
