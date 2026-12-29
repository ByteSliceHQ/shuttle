import type { MachineStorage } from '../providers/archil'

/** A Durable Object's alarm and storage, kept in memory. `at` is when the alarm is set for. */
export function machineStorage(): MachineStorage & { at: number | null } {
  const kept = new Map<string, { image: string; at: number }>()

  const storage: MachineStorage & { at: number | null } = {
    at: null,
    async get(key) {
      return kept.get(key)
    },
    async put(key, value) {
      kept.set(key, value)
    },
    async setAlarm(time) {
      storage.at = time
    },
    async deleteAlarm() {
      storage.at = null
    },
  }

  return storage
}
