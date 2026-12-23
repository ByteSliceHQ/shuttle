import { parseComparison } from '@shuttle/api'

import { hasText } from '../../lib/text'
import type { WorkspaceRepo } from './sandbox'
import {
  comparisonTitle,
  pullShown,
  SESSION,
  shortRef,
  shortSha,
  type RunPull,
} from './workspace-comparison'

/**
 * A comparison told in words, with what each stretch of them is, so a page can set a branch or a
 * count apart without writing the sentence again.
 */
export interface Word {
  readonly kind: 'text' | 'strong' | 'ref' | 'commit'
  readonly text: string
  /** The whole name, where `text` is a long branch name with its middle left out. */
  readonly title?: string
}

const text = (value: string): Word => ({ kind: 'text', text: value })
const strong = (value: string): Word => ({ kind: 'strong', text: value })
const commit = (sha: string): Word => ({ kind: 'commit', text: shortSha(sha) })

function ref(name: string): Word {
  const short = shortRef(name)

  return short === name ? { kind: 'ref', text: name } : { kind: 'ref', text: short, title: name }
}

export function fileCount(count: number): string {
  return `${count} ${count === 1 ? 'file' : 'files'}`
}

/** What a comparison goes by, as `comparisonTitle` has it, with its branches shortened. */
export function comparisonName(
  against: string,
  repo: WorkspaceRepo,
  pulls: readonly RunPull[],
): readonly Word[] {
  const parsed = parseComparison(against)
  const title = comparisonTitle(against, repo, pulls)

  if (pullShown(against, pulls, repo) !== undefined) {
    return [text(title)]
  }

  if (parsed?.kind === 'range') {
    return [ref(parsed.head), text(' from '), ref(parsed.base)]
  }

  if (parsed?.kind === 'ref' && !title.startsWith('Since')) {
    return [text('Compared with '), ref(parsed.ref)]
  }

  return [text(title)]
}

/** A plain sentence saying exactly which changes are listed. */
export function comparisonSentence(
  repo: WorkspaceRepo,
  shown: RunPull | undefined,
): readonly Word[] {
  const { comparison } = repo
  const parsed = parseComparison(comparison?.against ?? SESSION)
  const files = strong(fileCount(repo.changes.length))
  const baseSha = hasText(comparison?.baseSha) ? comparison.baseSha : null

  const split =
    comparison?.baseMode === 'tip'
      ? [
          text(
            ' The two share no history in the sandbox, so this is measured from its latest commit.',
          ),
        ]
      : []

  if (comparison === undefined) {
    return [
      files,
      text(' changed since the session started from '),
      ref(repo.defaultBranch),
      text(', as last saved.'),
    ]
  }

  if (shown !== undefined) {
    return [
      files,
      text(' in '),
      strong(`PR #${shown.pull.number}`),
      text(': '),
      ref(shown.pull.headRef),
      text(' compared with '),
      ref(shown.pull.baseRef),
      text(parsed?.kind === 'ref' ? ', including work not pushed yet.' : '.'),
      ...split,
    ]
  }

  switch (parsed?.kind) {
    case 'uncommitted':
      return [
        files,
        text(' changed since the last commit'),
        ...(hasText(repo.head?.branch) ? [text(' on '), ref(repo.head.branch)] : []),
        text('. None of it is in a commit yet.'),
      ]

    case 'ref': {
      const after = repo.commits?.find((item) => item.sha.startsWith(parsed.ref))

      return after !== undefined
        ? [
            files,
            text(' changed after '),
            commit(after.sha),
            text(` “${after.subject}”, up to the working tree.`),
          ]
        : [
            files,
            text(` ${repo.changes.length === 1 ? 'differs' : 'differ'} between this work and `),
            ref(parsed.ref),
            ...(baseSha !== null && comparison.baseMode === 'merge-base'
              ? [text(', counted from where they split at '), commit(baseSha)]
              : []),
            text('.'),
            ...split,
          ]
    }

    case 'range':
      return [
        files,
        text(' changed on '),
        ref(parsed.head),
        text(' since it split from '),
        ref(parsed.base),
        text('. Work not committed is not included.'),
        ...split,
      ]

    case 'session':
    case undefined:
      return [
        files,
        text(' changed since the session started from '),
        ref(repo.defaultBranch),
        ...(baseSha === null ? [] : [text(' at '), commit(baseSha)]),
        text(', committed or not.'),
      ]
  }
}
