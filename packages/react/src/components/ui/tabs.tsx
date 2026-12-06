import { Tabs as TabsPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn'

/**
 * `pill` is Shuttle's own look. `plain` gives the behaviour alone (one tab stop, arrow keys,
 * Home and End) to a strip that draws itself: style its triggers by `data-state`.
 */
type Variant = 'pill' | 'plain'

function Tabs({
  className,
  variant = 'pill',
  ...props
}: ComponentProps<typeof TabsPrimitive.Root> & { variant?: Variant }) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn(variant === 'pill' && 'flex flex-col gap-2', className)}
      {...props}
    />
  )
}

function TabsList({
  className,
  variant = 'pill',
  ...props
}: ComponentProps<typeof TabsPrimitive.List> & { variant?: Variant }) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        variant === 'pill' &&
          'bg-secondary/70 text-muted-foreground inline-flex h-7 w-fit shrink-0 items-center justify-center rounded-md p-0.5',
        className,
      )}
      {...props}
    />
  )
}

/** After a tab is closed from the keyboard, focus goes to the tab now in front. */
function focusAfterClose(tabs: HTMLElement) {
  if (tabs.contains(document.activeElement)) {
    return
  }

  // With no tab left, whatever else the strip holds (a button that opens one) takes it.
  const next =
    tabs.querySelector<HTMLElement>('[role="tab"][data-state="active"]') ??
    tabs.querySelector<HTMLElement>('[role="tab"], button:not([disabled])')

  next?.focus()
}

function TabsTrigger({
  className,
  variant = 'pill',
  onClose,
  onKeyDown,
  ...props
}: ComponentProps<typeof TabsPrimitive.Trigger> & {
  variant?: Variant
  /**
   * For a tab that can be closed: Delete or Backspace on it calls this, so a close button
   * beside it can stay out of the tab order.
   */
  onClose?: () => void
}) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      aria-keyshortcuts={onClose === undefined ? undefined : 'Delete'}
      onKeyDown={(event) => {
        onKeyDown?.(event)

        if (
          onClose === undefined ||
          event.defaultPrevented ||
          (event.key !== 'Delete' && event.key !== 'Backspace')
        ) {
          return
        }

        const tabs = event.currentTarget.closest<HTMLElement>('[data-slot="tabs"]')

        event.preventDefault()
        onClose()

        // The closed tab is gone by the next frame, and focus with it.
        if (tabs !== null) {
          requestAnimationFrame(() => focusAfterClose(tabs))
        }
      }}
      className={cn(
        variant === 'pill'
          ? 'focus-visible:ring-ring/50 hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground inline-flex h-6 items-center justify-center gap-1.5 rounded-sm px-2.5 text-xs font-medium whitespace-nowrap transition-colors duration-150 focus-visible:ring-[3px] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 data-[state=active]:shadow-sm [&_svg]:size-3.5'
          : 'outline-none',
        className,
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn('min-h-0 flex-1 outline-none', className)}
      {...props}
    />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger }
