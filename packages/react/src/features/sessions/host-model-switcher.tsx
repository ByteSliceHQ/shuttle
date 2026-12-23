import { ChevronDown, Sparkles } from 'lucide-react'

import type { HostLlmProvider } from '@shuttle/api'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu'
import { cn } from '../../lib/cn'

/** Picks among the models of the host's own inference provider, where it offers several. */
export function HostModelSwitcher({
  provider,
  value,
  onChange,
  disabled,
  className,
}: {
  provider: HostLlmProvider
  value: string
  onChange: (modelId: string) => void
  disabled: boolean
  className?: string | undefined
}) {
  const active = provider.models.find((entry) => entry.id === value) ?? provider.models[0]

  const label = active?.shortLabel ?? active?.label ?? provider.providerLabel

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={`${provider.providerLabel} model`}
        className={cn(
          'text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 data-[state=open]:bg-accent data-[state=open]:text-foreground ease-snappy flex h-7 max-w-44 min-w-0 shrink items-center gap-1 rounded-md px-2 text-xs whitespace-nowrap transition-[background-color,color,transform] duration-150 outline-none focus-visible:ring-[3px] active:scale-[0.97] disabled:opacity-50 sm:max-w-56',
          className,
        )}
      >
        <Sparkles className="size-3 shrink-0 opacity-75" />
        <span className="truncate">{label}</span>
        <ChevronDown className="size-3 shrink-0 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" sideOffset={8} className="w-64">
        <DropdownMenuLabel>{provider.providerLabel}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {provider.models.map((entry) => (
            <DropdownMenuRadioItem key={entry.id} value={entry.id} description={entry.description}>
              <span>{entry.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
