import type { ToolCallItem } from './session-feed'
import { toolPathOf } from './tool-args'

/** What a tool call does, as far as its name says. */
type ToolKind = 'read' | 'edit' | 'run' | 'search' | 'other'

// Shuttle's own tools and the ones the vendors' agents use, by the name each is called with.
const KINDS = new Map<string, ToolKind>([
  ['read', 'read'],
  ['read_file', 'read'],
  ['view', 'read'],
  ['cat', 'read'],
  ['notebookread', 'read'],
  ['write', 'edit'],
  ['write_file', 'edit'],
  ['edit', 'edit'],
  ['edit_file', 'edit'],
  ['multiedit', 'edit'],
  ['apply_patch', 'edit'],
  ['str_replace', 'edit'],
  ['notebookedit', 'edit'],
  ['bash', 'run'],
  ['shell', 'run'],
  ['exec', 'run'],
  ['run_command', 'run'],
  ['grep', 'search'],
  ['glob', 'search'],
  ['search', 'search'],
  ['find', 'search'],
  ['ls', 'search'],
  ['list', 'search'],
  ['list_files', 'search'],
])

/** What a tool does, by the name it is called with. */
export function toolKind(name: string): ToolKind {
  return KINDS.get(name.toLowerCase()) ?? 'other'
}

function kindOf(call: ToolCallItem): ToolKind {
  return toolKind(call.name)
}

function pathOf(call: ToolCallItem): string | undefined {
  return toolPathOf(call.args)
}

function counted(count: number, one: string, many: string): string {
  return count === 1 ? one : many.replace('#', String(count))
}

function phrase(kind: ToolKind, count: number, alone: boolean): string {
  switch (kind) {
    case 'read':
      return counted(count, 'read 1 file', 'read # files')
    case 'edit':
      return counted(count, 'edited 1 file', 'edited # files')
    case 'run':
      return counted(count, 'ran 1 command', 'ran # commands')
    case 'search':
      return counted(count, 'searched once', 'searched # times')
    case 'other':
      return alone
        ? counted(count, 'used 1 tool', 'used # tools')
        : counted(count, 'used 1 other tool', 'used # other tools')

    default: {
      const exhaustive: never = kind
      return exhaustive
    }
  }
}

/**
 * What a burst of tool calls did, as a fragment that can follow the agent's name: "read 3 files,
 * edited 2 files, ran 1 command". Kinds come in the order the agent first did each. A file read
 * or edited twice counts once.
 */
export function toolSummary(calls: readonly ToolCallItem[]): string {
  const order: ToolKind[] = []
  const paths = new Map<ToolKind, Set<string>>()
  const unnamed = new Map<ToolKind, number>()

  for (const call of calls) {
    const kind = kindOf(call)

    if (!order.includes(kind)) {
      order.push(kind)
    }

    const path = kind === 'read' || kind === 'edit' ? pathOf(call) : undefined

    if (path !== undefined && path !== '') {
      paths.set(kind, (paths.get(kind) ?? new Set()).add(path))
    } else {
      unnamed.set(kind, (unnamed.get(kind) ?? 0) + 1)
    }
  }

  if (order.length === 0) {
    return 'used 0 tools'
  }

  return order
    .map((kind) =>
      phrase(kind, (paths.get(kind)?.size ?? 0) + (unnamed.get(kind) ?? 0), order.length === 1),
    )
    .join(', ')
}

/** What a tool call still under way is doing, as a fragment: "reading", "running bash". */
export function runningSummary(call: ToolCallItem | undefined): string {
  if (call === undefined) {
    return 'running tool…'
  }

  const kind = kindOf(call)

  switch (kind) {
    case 'read':
      return 'reading…'
    case 'edit':
      return 'editing…'
    case 'search':
      return 'searching…'
    case 'run':
      return 'running…'
    case 'other':
      return `running ${call.name}…`

    default: {
      const exhaustive: never = kind
      return exhaustive
    }
  }
}

/**
 * How long a finished burst took, from its first call starting to its last one ending.
 * Undefined while any call is under way, and for a burst recorded before calls kept their times.
 */
export function toolsDuration(calls: readonly ToolCallItem[]): number | undefined {
  let first: number | undefined
  let last: number | undefined

  for (const call of calls) {
    if (call.startedAt === undefined || call.finishedAt === undefined) {
      return undefined
    }

    first = first === undefined ? call.startedAt : Math.min(first, call.startedAt)
    last = last === undefined ? call.finishedAt : Math.max(last, call.finishedAt)
  }

  return first === undefined || last === undefined ? undefined : Math.max(0, last - first)
}
