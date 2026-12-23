import { Plus, X } from 'lucide-react'
import { useRef, useState, type DragEvent } from 'react'

import type { ArtifactTabs } from '../public'
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ScrollArea,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../ui'

/** The session's tabs as a strip that can be put in another order, and the menu that opens one. */
export function TabStrip({ tabs, launchers, reorder }: Omit<ArtifactTabs, 'error'>) {
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const dragOverId = useRef<string | null>(null)

  const order = tabs.map((tab) => tab.id)

  function dropOn(targetId: string) {
    if (draggingId === null || draggingId === targetId) {
      return
    }

    const next = order.filter((id) => id !== draggingId)
    const index = next.indexOf(targetId)

    if (index < 0) {
      return
    }

    next.splice(index, 0, draggingId)
    reorder(next)
  }

  return (
    <Tabs
      variant="plain"
      // An artifact can be costly to draw, so the arrows only move and Enter or Space opens it.
      activationMode="manual"
      value={tabs.find((tab) => tab.active)?.id ?? ''}
      onValueChange={(id) => tabs.find((tab) => tab.id === id)?.show()}
      className="flex h-12 shrink-0 items-center gap-0.5 border-b px-1.5"
    >
      <TabsList variant="plain" asChild>
        <ScrollArea
          horizontal
          vertical={false}
          barClassName="h-1.5"
          className="min-w-0 flex-1"
          viewportClassName="[&>div]:flex! [&>div]:h-12 [&>div]:w-max [&>div]:items-center [&>div]:gap-0.5"
        >
          {tabs.map(({ id, label, icon, active, close }) => (
            <TabsTrigger
              key={id}
              variant="plain"
              value={id}
              // The artifact in front is drawn by the pane, not in a panel of this strip.
              aria-controls={undefined}
              onClose={close}
              draggable
              onDragStart={(event: DragEvent) => {
                setDraggingId(id)
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', id)
              }}
              onDragEnd={() => {
                setDraggingId(null)
                dragOverId.current = null
              }}
              onDragOver={(event: DragEvent) => {
                event.preventDefault()
                dragOverId.current = id
              }}
              onDrop={(event: DragEvent) => {
                event.preventDefault()
                dropOn(id)
                setDraggingId(null)
              }}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault()
                  close()
                }
              }}
              title={label}
              className={cn(
                'group focus-visible:ring-ring/50 relative inline-flex h-7 max-w-44 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] transition-[color,background-color,opacity] duration-100 ease-out focus-visible:ring-2',
                active
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                draggingId === id && 'opacity-50',
              )}
            >
              <span className="text-muted-foreground [&_svg]:size-3.5">{icon}</span>
              <span className="min-w-0 truncate" dir="auto">
                {label}
              </span>
              <span
                role="button"
                tabIndex={-1}
                aria-label={`Close ${label}`}
                onClick={(event) => {
                  event.stopPropagation()
                  close()
                }}
                className={cn(
                  'text-muted-foreground hover:text-foreground hover:bg-background/70 -mr-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm transition-opacity duration-100',
                  active ? 'opacity-70' : 'opacity-0 group-hover:opacity-70',
                )}
              >
                <X className="size-3" />
              </span>
            </TabsTrigger>
          ))}
        </ScrollArea>
      </TabsList>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Open artifact" className="shrink-0">
            <Plus />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {launchers.map(({ kind, label, icon, open }) => (
            <DropdownMenuItem key={kind} onSelect={open}>
              {icon}
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </Tabs>
  )
}
