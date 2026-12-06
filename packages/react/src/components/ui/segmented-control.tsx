import { cn } from '../../lib/cn'
import { RadioGroup, RadioGroupItem } from './radio-group'

const groupClass = {
  sm: 'p-px',
  md: 'bg-background p-0.5',
}

const itemClass = {
  sm: 'h-[18px] rounded-[5px] px-1.5 text-[11px]',
  md: 'h-6 rounded px-2 transition-colors duration-100 data-[state=checked]:font-medium',
}

/** A two- or three-way switch drawn as one control. Named by `label` or `aria-labelledby`. */
function SegmentedControl<T extends string>({
  label,
  value,
  onChange,
  options,
  size = 'sm',
  disabled,
  className,
  'aria-labelledby': labelledBy,
}: {
  label?: string
  'aria-labelledby'?: string
  /** Null while nothing is chosen yet. */
  value: T | null
  onChange: (value: T) => void
  options: readonly { readonly value: T; readonly label: string; readonly count?: number }[]
  size?: 'sm' | 'md'
  disabled?: boolean
  className?: string
}) {
  return (
    <RadioGroup
      aria-label={label}
      aria-labelledby={labelledBy}
      value={value ?? ''}
      disabled={disabled}
      onValueChange={(next) => {
        const option = options.find((entry) => entry.value === next)

        if (option) {
          onChange(option.value)
        }
      }}
      className={cn('inline-flex shrink-0 rounded-md border', groupClass[size], className)}
    >
      {options.map((option) => (
        <RadioGroupItem
          key={option.value}
          value={option.value}
          className={cn(
            'focus-visible:ring-ring/50 text-muted-foreground hover:text-foreground data-[state=checked]:bg-accent data-[state=checked]:text-foreground flex items-center gap-1 focus-visible:ring-2 disabled:opacity-50',
            itemClass[size],
          )}
        >
          {option.label}
          {option.count !== undefined && option.count > 0 ? (
            <span className="tabular-nums opacity-70">{option.count}</span>
          ) : null}
        </RadioGroupItem>
      ))}
    </RadioGroup>
  )
}

export { SegmentedControl }
