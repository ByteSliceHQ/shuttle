import { LoaderCircle } from 'lucide-react'

import type { WorkspaceFolder, WorkspaceTree } from '@shuttle/react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@shuttle/react/ui'

/** A repository as a folder links it. */
export type LinkedRepo = WorkspaceFolder['repos'][number]

function fullNameOf(repo: LinkedRepo): string | null {
  return repo.origin.kind === 'github'
    ? `${repo.origin.owner}/${repo.origin.name}`.toLowerCase()
    : null
}

/**
 * Whether unlinking `repo` from `folderId` deletes Shuttle's copy of it, and with that the work
 * sessions saved there: it has such a copy (a `store`), and no other folder links the repository.
 * This is the Worker's rule (`apps/worker/src/github/repo-links.ts`), read from what the app
 * already has so an unlink can ask first. The Worker decides; this only says when to ask.
 */
export function unlinkDeletesSavedWork(
  tree: Pick<WorkspaceTree, 'folders'>,
  folderId: string,
  repo: LinkedRepo,
): boolean {
  const fullName = fullNameOf(repo)

  if (fullName === null || repo.store === null) {
    return false
  }

  return !Object.values(tree.folders).some(
    (folder) =>
      folder.folderId !== folderId && folder.repos.some((other) => fullNameOf(other) === fullName),
  )
}

/**
 * Asks before a repository's last link is taken away, which deletes Shuttle's copy of it and the
 * work sessions saved there. Shown when `unlinkDeletesSavedWork` says so; any other unlink loses
 * nothing and needs no asking. Where the viewer is not `allowed`, it says who is and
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
  repo: Pick<LinkedRepo, 'label'>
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
