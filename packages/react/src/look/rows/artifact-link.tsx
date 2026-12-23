import { ArrowRight } from 'lucide-react'
import type { ReactNode } from 'react'

/** A quiet button under a message that opens what the message is about in the artifacts pane. */
export function ArtifactLink({
  icon,
  onOpen,
  children,
}: {
  icon: ReactNode
  onOpen: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="text-muted-foreground hover:text-foreground hover:bg-accent/60 bg-card/60 ease-snappy inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-[background-color,color,transform] duration-150 active:scale-[0.97] [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {icon}
      <span className="min-w-0 truncate">{children}</span>
      <ArrowRight className="opacity-60" />
    </button>
  )
}
