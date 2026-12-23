import { useCallback, useEffect, useRef, useState } from 'react'

import { errorMessage } from '../../lib/cn'
import type { ComposerFile } from '../../parts/composer'
import { useShuttleHost } from '../../shuttle'
import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  formatBytes,
  uploadAsset,
  type MediaAsset,
} from './media'

/** A file chosen for the message being written. It uploads as soon as it is chosen. */
export interface PendingAttachment extends ComposerFile {
  /** Settles when the upload does. A message sent meanwhile waits on it. */
  readonly uploaded: Promise<MediaAsset>
  readonly cancel: () => void
}

/**
 * The files attached to the message being written. Each uploads on its own while the person
 * keeps typing, so sending rarely has to wait.
 */
export function useComposerAttachments(runId: string) {
  const host = useShuttleHost()
  const [attachments, setAttachments] = useState<readonly PendingAttachment[]>([])
  const [rejection, setRejection] = useState<string | null>(null)
  /** The latest files, for callbacks that must not change identity as files come and go. */
  const live = useRef(attachments)

  useEffect(() => {
    live.current = attachments
  }, [attachments])

  // Previews are object URLs, which the browser keeps until they are released.
  useEffect(
    () => () => {
      for (const attachment of live.current) {
        attachment.cancel()

        if (attachment.previewUrl !== undefined) {
          URL.revokeObjectURL(attachment.previewUrl)
        }
      }
    },
    [],
  )

  const patch = useCallback((key: string, change: Partial<PendingAttachment>) => {
    setAttachments((current) =>
      current.map((attachment) =>
        attachment.key === key ? { ...attachment, ...change } : attachment,
      ),
    )
  }, [])

  const add = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) {
        return false
      }

      const room = MAX_ATTACHMENTS - live.current.length
      const accepted: PendingAttachment[] = []
      let refused: string | null = null

      for (const file of files) {
        if (accepted.length >= room) {
          refused = `A message can carry up to ${MAX_ATTACHMENTS} files.`
          break
        }

        if (file.size > MAX_ATTACHMENT_BYTES) {
          refused = `${file.name} is ${formatBytes(file.size)}. Files can be up to ${formatBytes(MAX_ATTACHMENT_BYTES)}.`
          continue
        }

        if (file.size === 0) {
          refused = `${file.name} is empty.`
          continue
        }

        const key = crypto.randomUUID()
        const controller = new AbortController()

        const uploaded = uploadAsset(host, runId, file, {
          signal: controller.signal,
          onProgress: (progress) => patch(key, { progress }),
        })

        uploaded.then(
          () => patch(key, { status: 'ready', progress: 1 }),
          (cause: unknown) => {
            if (!controller.signal.aborted) {
              patch(key, { status: 'error', error: errorMessage(cause) })
            }
          },
        )

        const pending: PendingAttachment = {
          key,
          name: file.name,
          type: file.type,
          size: file.size,
          previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
          status: 'uploading',
          progress: 0,
          uploaded,
          cancel: () => controller.abort(),
        }

        accepted.push(pending)
      }

      setRejection(refused)

      if (accepted.length > 0) {
        setAttachments((current) => [...current, ...accepted])
      }

      return accepted.length === files.length
    },
    [host, runId, patch],
  )

  const remove = useCallback((key: string) => {
    setAttachments((current) => {
      const removed = current.find((attachment) => attachment.key === key)

      removed?.cancel()

      if (removed?.previewUrl !== undefined) {
        URL.revokeObjectURL(removed.previewUrl)
      }

      return current.filter((attachment) => attachment.key !== key)
    })

    setRejection(null)
  }, [])

  /** Hands the current files to a message being sent and empties the composer. */
  const take = useCallback((): readonly PendingAttachment[] => {
    const taken = live.current

    setAttachments([])
    setRejection(null)

    return taken
  }, [])

  /** Puts files back, for a message that could not be sent. */
  const restore = useCallback((returned: readonly PendingAttachment[]) => {
    setAttachments((current) => [...returned, ...current])
  }, [])

  return { items: attachments, rejection, add, remove, take, restore }
}

/** Releases the previews of files whose message has been sent. */
export function releaseAttachments(attachments: readonly PendingAttachment[]) {
  for (const attachment of attachments) {
    if (attachment.previewUrl !== undefined) {
      URL.revokeObjectURL(attachment.previewUrl)
    }
  }
}
