import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type QueryKey,
} from '@tanstack/react-query'
import { useState } from 'react'

import { MachineDeletion, type MachineKept, type MachineState } from '@shuttle/api'

import { servesConnections } from '../../features/connections/queries'
import { errorMessage } from '../../lib/cn'
import { statusOf, useApi, useShuttleHost, type ShuttleHost } from '../../shuttle'

type Unsaved = Extract<MachineKept, { reason: 'unsaved' }>

/** What kept the machine, and why: a session's work, or work in a repository that is no session's. */
export type UnsavedWork = Unsaved['sessions'][number] | Unsaved['repositories'][number]

/**
 * Where the person's cloud machine stands. `none` is having none to delete, or not knowing yet;
 * `unknown` is that it could not be read. `kept` and `failed` are how the last try to delete it
 * ended, and it can be tried again.
 */
export type MachineStanding =
  | { readonly status: 'none' | 'ready' | 'deleting' | 'deleted' }
  | { readonly status: 'kept'; readonly kept: MachineKept }
  | { readonly status: 'unknown' | 'failed'; readonly error: string }

export type MachineStatus = MachineStanding['status']

/** The last try to delete it, from this page or an earlier one. */
export interface MachineAttempt {
  readonly status: 'idle' | 'pending' | 'success' | 'error'
  readonly outcome: MachineDeletion | undefined
  readonly error: string
}

/** What a read of the machine and the last try to delete it come to. */
export function machineStanding(
  read: { readonly deletable: boolean | undefined; readonly error: string | undefined },
  attempt: MachineAttempt | undefined,
): MachineStanding {
  if (attempt?.status === 'pending') {
    return { status: 'deleting' }
  }

  // What was read before still holds when reading it again failed.
  if (read.deletable === undefined) {
    return read.error === undefined ? { status: 'none' } : { status: 'unknown', error: read.error }
  }

  if (!read.deletable) {
    return { status: attempt?.outcome?.deleted === true ? 'deleted' : 'none' }
  }

  if (attempt?.status === 'error') {
    return { status: 'failed', error: attempt.error }
  }

  // One made since the last was deleted has nothing to do with it.
  return attempt?.outcome?.deleted === false
    ? { status: 'kept', kept: attempt.outcome.kept }
    : { status: 'ready' }
}

export interface MachineQuery {
  readonly queryKey: QueryKey
  readonly queryFn: (context: { readonly signal: AbortSignal }) => Promise<MachineState>
}

/**
 * Whether the person has a cloud machine to delete. A backend that does not serve sign-in, or is
 * from before it said, has none. From the desktop app too it is the cloud that is asked about.
 */
export function machineQuery(host: ShuttleHost): MachineQuery {
  return {
    queryKey: host.api.connections.machine.queryKey(),
    queryFn: async ({ signal }) => {
      if (!(await servesConnections(host))) {
        return { deletable: false }
      }

      try {
        return await host.client.connections.machine(undefined, { context: {}, signal })
      } catch (cause) {
        if (statusOf(cause) === 404) {
          return { deletable: false }
        }

        throw cause
      }
    },
  }
}

export interface MachineValue {
  readonly standing: MachineStanding
  /** Whether the person is being asked to confirm. */
  readonly confirming: boolean
  /** Asks the person to confirm. Nothing where there is no machine, or it is being deleted. */
  readonly ask: () => void
  readonly cancel: () => void
  /** Deletes the machine, once the person has confirmed. */
  readonly confirm: () => void
}

/**
 * The person's own cloud machine, and deleting it. Every session's work is saved first, which can
 * take minutes, so a deletion is followed from wherever this is used: leaving the page and coming
 * back shows it still under way, or what came of it.
 */
export function useMachine(): MachineValue {
  const host = useShuttleHost()
  const api = useApi()
  const queryClient = useQueryClient()
  const { data, error } = useQuery(machineQuery(host))
  const [asking, setAsking] = useState(false)
  const mutationKey = api.connections.deleteMachine.mutationKey()

  const attempts = useMutationState<MachineAttempt>({
    filters: { mutationKey },
    select: ({ state }) => ({
      status: state.status,
      outcome: MachineDeletion.safeParse(state.data).data,
      error: errorMessage(state.error),
    }),
  })

  const { mutate } = useMutation(
    api.connections.deleteMachine.mutationOptions({
      onSuccess: (outcome) => {
        if (outcome.deleted) {
          queryClient.setQueryData(machineQuery(host).queryKey, { deletable: false })
        }
      },
      // Its sign-ins go with it. The agents' models are left alone: asking an agent for them runs
      // it, which would make a new machine.
      onSettled: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.connections.machine.key() }),
          queryClient.invalidateQueries({ queryKey: api.connections.list.key() }),
        ]),
    }),
  )

  const standing = machineStanding(
    { deletable: data?.deletable, error: error?.message },
    attempts.at(-1),
  )

  const deletable = canDelete(standing.status)

  return {
    standing,
    confirming: asking && deletable,
    ask: () => setAsking(deletable),
    cancel: () => setAsking(false),
    confirm: () => {
      setAsking(false)

      // Two at once would have the second make a new machine to look for sessions on.
      if (deletable && queryClient.isMutating({ mutationKey }) === 0) {
        mutate(undefined)
      }
    },
  }
}

/** Whether a machine that stands so can be asked to go. */
export function canDelete(status: MachineStatus): boolean {
  return status === 'ready' || status === 'kept' || status === 'failed'
}
