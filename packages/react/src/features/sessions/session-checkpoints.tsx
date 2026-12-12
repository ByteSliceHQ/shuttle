import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Download, GitFork, RotateCcw } from 'lucide-react'
import { useState } from 'react'

import type { Checkpoint, CheckpointAction } from '@shuttle/api'

import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { fullDateTime } from '../../lib/time'
import { useApi, useShuttleHost } from '../../shuttle'
import { invalidateWorktree } from '../artifacts/sandbox'
import { useSteadySession } from './session'

function downloadZip(zip: string, id: string) {
  const bytes = Uint8Array.from(atob(zip), (char) => char.charCodeAt(0))
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }))
  link.download = 'checkpoint-' + id.slice(0, 8) + '.zip'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

export function SessionCheckpoints({ repo }: { repo: string }) {
  const { runId, activity } = useSteadySession()
  const api = useApi()
  const host = useShuttleHost()
  const queries = useQueryClient()
  const [name, setName] = useState('')
  const [items, setItems] = useState<Checkpoint[]>([])
  const [confirm, setConfirm] = useState<string | null>(null)
  const [message, setMessage] = useState('')

  const request = useMutation(
    api.sandbox.checkpoints.mutationOptions({
      gcTime: 0,
      retry: false,
      onSuccess(data, { action }) {
        setItems(data.items)
        setConfirm(null)

        if (action.kind === 'create') {
          setName('')
          setMessage('Saved a local checkpoint.')
        } else if (action.kind === 'restore') {
          setMessage('Restored files. Your previous files are in a recovery checkpoint.')
        } else if (action.kind === 'fork' && data.branch !== null) {
          setMessage(
            'Created local branch ' + data.branch + '. The session stayed on its original branch.',
          )
        } else if (action.kind === 'download' && data.zip !== null) {
          downloadZip(data.zip, action.id)
        }
      },
      onSettled(_data, _error, { action }) {
        if (action.kind === 'restore' || action.kind === 'fork') {
          void invalidateWorktree(host, queries, runId)

          void queries.invalidateQueries({
            queryKey: api.sandbox.branches.key({ input: { id: runId, repo } }),
          })
        }
      },
    }),
  )

  const busy = activity.activity !== 'idle' && activity.activity !== 'error'

  const run = (action: CheckpointAction) => {
    setMessage('')
    setConfirm(null)
    request.mutate({ id: runId, repo, action })
  }

  return (
    <details
      className="text-xs"
      onToggle={(event) => {
        if (event.currentTarget.open && !busy && !request.isPending) {
          run({ kind: 'list' })
        }
      }}
    >
      <summary className="hover:text-foreground text-muted-foreground cursor-pointer py-1">
        Checkpoints
      </summary>
      <p className="text-muted-foreground mb-2 text-[11px]">
        Saved files on this machine only. Includes untracked files, skips ignored files. Download a
        ZIP before replacing the machine.
      </p>
      {busy ? <p>Wait for the agents to finish.</p> : null}
      <fieldset className="min-w-0 space-y-2" disabled={busy || request.isPending}>
        <div className="flex items-center gap-1">
          <Input
            aria-label="Checkpoint name"
            placeholder="Before redesign"
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-7 min-w-0 text-xs"
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={name.trim() === ''}
            onClick={() => run({ kind: 'create', name: name.trim() })}
          >
            Save
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => run({ kind: 'list' })}>
            Reload
          </Button>
        </div>
        {request.isPending || message !== '' ? (
          <p role="status" className="break-words">
            {request.isPending ? 'Working…' : message}
          </p>
        ) : null}
        {request.error ? (
          <p role="alert" className="text-destructive break-words">
            {request.error.message} Reload to check the latest checkpoints.
          </p>
        ) : null}
        {items.map((item) => (
          <div key={item.id} className="space-y-1">
            <div className="flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <p className="truncate" title={item.name}>
                  {item.name}
                </p>
                <p className="text-muted-foreground text-[10px]">{fullDateTime(item.at)}</p>
              </div>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                title="Download source ZIP (up to 8 MB)"
                aria-label={'Download ' + item.name}
                onClick={() => run({ kind: 'download', id: item.id })}
              >
                <Download />
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                title="Create a local branch here without switching"
                onClick={() => run({ kind: 'fork', id: item.id })}
              >
                <GitFork />
                Fork
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => setConfirm(item.id)}>
                <RotateCcw />
                Restore
              </Button>
            </div>
            {confirm === item.id ? (
              <div className="bg-muted space-y-2 rounded-md p-2">
                <p>
                  Replace files in {repo} with this checkpoint? Save any open edits first. Your
                  branch and staging area stay as they are.
                </p>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="xs"
                    onClick={() => run({ kind: 'restore', id: item.id })}
                  >
                    Back up and restore
                  </Button>
                  <Button type="button" size="xs" variant="ghost" onClick={() => setConfirm(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        ))}
      </fieldset>
    </details>
  )
}
