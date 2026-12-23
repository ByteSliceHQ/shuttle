import { AlertCircle, FileAudio, FileText, FileVideo, Paperclip, X } from 'lucide-react'

import type { ComposerFile } from '../public'
import { cn, formatBytes, mediaKind } from '../ui'

/** One file that goes with the message, and how far it is on its way. */
export function FileChip({ file, onRemove }: { file: ComposerFile; onRemove: () => void }) {
  const { status } = file
  const kind = mediaKind(file.type)
  const percent = Math.round(file.progress * 100)

  const detail =
    status === 'error'
      ? (file.error ?? 'Could not upload')
      : status === 'uploading'
        ? `Uploading ${percent}%`
        : formatBytes(file.size)

  // A picture says what it is by itself.
  if (file.previewUrl !== undefined && status !== 'error') {
    return (
      <li
        title={file.name}
        className="group/chip bg-secondary relative size-11 shrink-0 overflow-hidden rounded-[8px] border"
      >
        <img src={file.previewUrl} alt={file.name} className="size-full object-cover" />
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${file.name}`}
          className="bg-background/85 text-foreground hover:bg-background focus-visible:ring-ring/50 absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full transition-opacity duration-150 outline-none focus-visible:opacity-100 focus-visible:ring-2 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/chip:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
        >
          <X className="size-2.5" />
        </button>
        {status === 'uploading' ? <UploadBar percent={percent} /> : null}
      </li>
    )
  }

  return (
    <li
      title={status === 'error' ? file.error : file.name}
      className={cn(
        'bg-secondary/60 relative flex h-9 max-w-56 min-w-0 items-center gap-1.5 overflow-hidden rounded-[8px] border pr-7 pl-2',
        status === 'error' && 'border-status-failed/50',
      )}
    >
      <span className="text-icon shrink-0 [&_svg]:size-3.5">
        {status === 'error' ? (
          <AlertCircle className="text-status-failed" />
        ) : kind === 'video' ? (
          <FileVideo />
        ) : kind === 'audio' ? (
          <FileAudio />
        ) : kind === 'pdf' ? (
          <FileText />
        ) : (
          <Paperclip />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11.5px] leading-tight font-medium" dir="auto">
          {file.name}
        </span>
        <span
          role={status === 'error' ? 'alert' : undefined}
          className={cn(
            'block truncate text-[10px] leading-tight tabular-nums',
            status === 'error' ? 'text-status-failed' : 'text-muted-foreground',
          )}
        >
          {detail}
        </span>
      </span>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${file.name}`}
        className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 absolute top-1 right-1 flex size-5 items-center justify-center rounded outline-none focus-visible:ring-[3px]"
      >
        <X className="size-3" />
      </button>
      {status === 'uploading' ? <UploadBar percent={percent} /> : null}
    </li>
  )
}

/** How far a file is on its way, along the bottom of its chip. */
function UploadBar({ percent }: { percent: number }) {
  return (
    <span
      aria-hidden
      className="bg-brand absolute bottom-0 left-0 h-0.5 origin-left transition-[width] duration-150 ease-out"
      style={{ width: `${Math.max(4, percent)}%` }}
    />
  )
}
