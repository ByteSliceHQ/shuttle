/** The person's own cloud machine, and deleting it. See `docs/parts.md`. */
export { Machine, useMachineState, type MachineRootState } from './machine'
export {
  machineQuery,
  useMachine,
  type MachineQuery,
  type MachineStanding,
  type MachineStatus,
  type MachineValue,
  type UnsavedSession,
} from './use-machine'
