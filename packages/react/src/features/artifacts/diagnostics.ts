import type * as EditModule from '@pierre/diffs/edit'

import type { DiagnosticSeverity, FileDiagnostic, FileDiagnostics } from '@shuttle/api'

import { hasText } from '../../lib/text'

/** Problems worth a line of their own under the code. Hints stay out of the way. */
const SHOWN_INLINE = new Set<DiagnosticSeverity>(['error', 'warning'])

/** `TS2322`, or whatever the server calls the rule. */
export function diagnosticCode(diagnostic: FileDiagnostic): string | null {
  if (!hasText(diagnostic.code)) {
    return null
  }

  return (diagnostic.source === 'ts' || diagnostic.source === 'typescript') &&
    /^\d+$/.test(diagnostic.code)
    ? `TS${diagnostic.code}`
    : diagnostic.code
}

/** The editor's squiggles: one per problem, with the message shown on hover. */
export function toMarkers(diagnostics: readonly FileDiagnostic[]): EditModule.Marker[] {
  return diagnostics.map((diagnostic) => {
    const code = diagnosticCode(diagnostic)

    const marker: EditModule.Marker = {
      start: { line: diagnostic.line - 1, character: diagnostic.column - 1 },
      end: { line: diagnostic.endLine - 1, character: diagnostic.endColumn - 1 },
      severity: diagnostic.severity,
      message: code !== null ? `${diagnostic.message} (${code})` : diagnostic.message,
    }

    if (hasText(diagnostic.source)) {
      marker.source = diagnostic.source
    }

    return marker
  })
}

/** Problems grouped under the line they start on, for the read-only views. */
export function byLine(diagnostics: readonly FileDiagnostic[]): Map<number, FileDiagnostic[]> {
  const lines = new Map<number, FileDiagnostic[]>()

  for (const diagnostic of diagnostics) {
    if (SHOWN_INLINE.has(diagnostic.severity)) {
      lines.set(diagnostic.line, [...(lines.get(diagnostic.line) ?? []), diagnostic])
    }
  }

  return lines
}

export function countLabel(diagnostics: readonly FileDiagnostic[]): string | null {
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length
  const warnings = diagnostics.filter((diagnostic) => diagnostic.severity === 'warning').length

  const parts = [
    errors > 0 ? `${errors} ${errors === 1 ? 'error' : 'errors'}` : null,
    warnings > 0 ? `${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : null,
  ].filter(Boolean)

  return parts.length > 0 ? parts.join(', ') : null
}

/** A language server's answer, once it has one. It has none while it is still starting. */
export function settled(answer: FileDiagnostics | undefined): FileDiagnostics | undefined {
  return answer?.status === 'pending' ? undefined : answer
}
