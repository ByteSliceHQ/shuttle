import { cn } from '../../lib/cn'

/** Stands in for a file while it, or what draws it, is fetched. */
export function FileLoading({ className }: { className?: string | undefined }) {
  return (
    <div
      className={cn(
        'text-muted-foreground flex min-h-0 flex-1 items-center justify-center text-xs',
        className,
      )}
    >
      Loading…
    </div>
  )
}
