import { useQuery } from '@tanstack/react-query'
import { Users } from 'lucide-react'
import { useState } from 'react'

import type { AgentTeam } from '@shuttle/api'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select'
import { type ShuttleHost, useShuttleHost } from '../../shuttle'

/**
 * The teams of agents the host offers for a new session, and its default. They are the host's
 * own declaration, which does not change while the page is open. A backend from before teams
 * does not serve them, so a refusal is not asked again.
 */
export function offeredTeamsQuery({ api }: ShuttleHost) {
  return api.teams.list.queryOptions({ staleTime: Infinity, retry: false })
}

/** The team a new session is about to start on, and the others it could. */
export interface StartTeam {
  /** Every team the host offers. Empty until they are read, and for a backend from before teams. */
  readonly teams: readonly AgentTeam[]
  /** The one picked, else the host's default. Undefined until the teams are read. */
  readonly team: AgentTeam | undefined
  /**
   * What to start the session with: the picked team's name, or nothing while the host's default
   * stands, which the backend then fills in.
   */
  readonly name: string | undefined
  readonly setTeam: (name: string) => void
}

/** The team a new session starts on: the host's default until the person picks another. */
export function useStartTeam(): StartTeam {
  const host = useShuttleHost()
  const { data } = useQuery(offeredTeamsQuery(host))
  const [picked, setPicked] = useState<string | undefined>()
  const teams = data?.teams ?? []
  const chosen = teams.find((team) => team.name === picked)

  return {
    teams,
    team: chosen ?? teams.find((team) => team.name === data?.defaultTeam) ?? teams[0],
    name: chosen?.name,
    setTeam: setPicked,
  }
}

/**
 * Picks the team a new session starts on. It shows only where there is a choice: a host that
 * offers one team has nothing to pick.
 */
export function TeamPicker({ start, disabled = false }: { start: StartTeam; disabled?: boolean }) {
  if (start.teams.length < 2) {
    return null
  }

  return (
    <Select value={start.team?.name} onValueChange={start.setTeam} disabled={disabled}>
      <SelectTrigger
        className="h-7 w-auto max-w-56 min-w-36 gap-1.5 text-xs [&>span]:truncate"
        aria-label="Team"
      >
        <Users className="text-muted-foreground size-3.5 shrink-0" />
        <SelectValue placeholder="Team" />
      </SelectTrigger>
      <SelectContent className="max-w-80">
        {start.teams.map((team) => (
          <SelectItem key={team.name} value={team.name}>
            <span className="truncate">{team.label}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
