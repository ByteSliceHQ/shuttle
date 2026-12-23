import { Ellipsis } from 'lucide-react'
import { createContext, type ReactNode } from 'react'

import { Button } from '../../components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu'
import { Trigger, type TriggerProps } from '../../parts/trigger'

/** Whether a part is inside the session's menu, where it is one of the menu's items. */
export const InSessionMenu = createContext(false)

/** The session's menu: a button, and what is given to it in a popup. */
export function SessionMenu({ children, ...trigger }: TriggerProps & { children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Trigger
          {...trigger}
          own={<Button variant="ghost" size="icon-sm" className={trigger.className} />}
          aria-label="More session actions"
        >
          <Ellipsis />
        </Trigger>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <InSessionMenu value>{children}</InSessionMenu>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
