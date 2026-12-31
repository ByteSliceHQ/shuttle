import { orgOfRun, type MachineDeletion } from '@shuttle/api'
import { orgOfSandbox } from '@shuttle/sandbox/names'
import type { SessionOnDisk } from '@shuttle/sandbox/sessions-on-disk'

import type { EngineEnv, SessionSandboxStub } from '../env'
import { loomsStub } from '../looms-stub'
import type { WorkSaved } from '../session/saved-work'
import { badRequest } from './base'

type Machine = Pick<SessionSandboxStub, 'sessionsOnDisk' | 'unsavedOnDisk' | 'destroy'>

const inWords = new Intl.ListFormat('en')

/** How many commits an answer names for a repository. The next one names the next. */
const COMMITS_NAMED = 20

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * Deletes a person's machine and its disk, once every session with files on it has saved its work.
 * The list of sessions is the disk's own, so one that no list elsewhere names is not missed. When
 * one of them is not known to be saved, the disk has something no save holds, or something is at
 * work on the machine, it is kept.
 */
export async function deleteMachine(
  env: EngineEnv,
  machine: Machine,
  sandboxName: string,
): Promise<MachineDeletion> {
  const { sessions, seen } = await machine.sessionsOnDisk()

  const save = async ({ runId, entries }: SessionOnDisk): Promise<WorkSaved> => {
    // The names come from a disk its owner can write to, so only their own organization's
    // sessions are asked anything.
    if (orgOfRun(runId) !== orgOfSandbox(sandboxName)) {
      return { saved: false, why: 'It is not a session of this organization.' }
    }

    return loomsStub(env.LOOMS_RUN, runId)
      .confirmWorkSaved(sandboxName, entries)
      .catch((cause: unknown): WorkSaved => ({ saved: false, why: messageOf(cause) }))
  }

  const saves = await Promise.all(
    sessions.map(async (session) => ({ runId: session.runId, ...(await save(session)) })),
  )

  // Every save is in by now, so what is in none of them is what would be lost.
  const latest = saves.flatMap((each) => (each.saved ? each.snapshots : []))

  const repositories = saves.every(({ saved }) => saved)
    ? (await machine.unsavedOnDisk(latest)).repositories.map(({ name, left, commits }) => ({
        name,
        why: `It has ${inWords.format(left)} that no save holds.`,
        commits: commits.slice(0, COMMITS_NAMED),
      }))
    : []

  // Saving takes a while. A session that has done anything since is not saved any more.
  const checked = await Promise.all(
    saves.map(async (each) => {
      if (!each.saved) {
        return each
      }

      const tail = await loomsStub(env.LOOMS_RUN, each.runId)
        .getStreamTail()
        .catch(() => null)

      return tail === each.tail
        ? each
        : { runId: each.runId, saved: false as const, why: 'It did something while it was saved.' }
    }),
  )

  const unsaved = checked.flatMap((each) =>
    each.saved ? [] : [{ sessionId: each.runId, why: each.why }],
  )

  if (unsaved.length > 0 || repositories.length > 0) {
    return { deleted: false, kept: { reason: 'unsaved', sessions: unsaved, repositories } }
  }

  // Refused when anything was done there since, such as a turn that started after the last look.
  const { outcome } = await machine.destroy(seen)

  if (outcome === 'kept') {
    throw badRequest('this host keeps the machines it makes')
  }

  return outcome === 'deleted' ? { deleted: true } : { deleted: false, kept: { reason: 'in-use' } }
}
