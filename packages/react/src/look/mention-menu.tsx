import { AtSign, FileText, MessagesSquare } from 'lucide-react'

import { SessionComposer } from '../public'

const ICONS = { agent: AtSign, session: MessagesSquare, file: FileText } as const

/** What `@` offers, above the message box. */
export function MentionMenu() {
  return (
    <SessionComposer.Mentions className="bg-popover text-popover-foreground absolute inset-x-0 bottom-full z-20 mb-2 max-h-80 overflow-y-auto rounded-lg border p-1 shadow-lg shadow-black/20">
      {(menu) => (
        <>
          {menu.groups.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <div className="text-muted-foreground px-2 pt-1.5 pb-1 text-[11px] font-medium">
                {group.label}
              </div>
              {group.options.map((option) => {
                const Icon = ICONS[option.kind]

                return (
                  <SessionComposer.Mention
                    key={`${option.kind}:${option.id}`}
                    option={option}
                    className="data-[active]:bg-accent data-[active]:text-accent-foreground flex cursor-default items-center gap-2 rounded-md px-2 py-1 text-[12.5px]"
                  >
                    <Icon className="text-muted-foreground size-3.5 shrink-0" />
                    <span className="shrink-0 truncate">{option.label}</span>
                    <span className="text-muted-foreground min-w-0 truncate text-[11px]">
                      {option.detail}
                    </span>
                  </SessionComposer.Mention>
                )
              })}
            </div>
          ))}
          {menu.note !== null ? (
            <div className="text-muted-foreground px-2 pt-1 pb-0.5 text-[11px]">{menu.note}</div>
          ) : null}
        </>
      )}
    </SessionComposer.Mentions>
  )
}
