import { shellQuote } from './exec-argv'
import type { PlacedFile } from './skills'
import { packTar } from './tar'
import type { Workspace } from './workspace'

/**
 * Replaces a directory in the sandbox with a set of files, in one go. A sandbox that runs
 * processes gets them as one archive, unpacked beside the directory and swapped in, so a reader
 * never finds it half written and many small files cost one write. A sandbox kept in memory has
 * no processes, so its files are written one at a time.
 *
 * Only a directory under `/workspace/.shuttle/` may be replaced: that is Shuttle's own, beside
 * every worktree, and nothing a session's work lives in.
 */

const PLACE_TIMEOUT_MS = 120_000

/** True for a directory `placeFiles` may replace. */
export function isPlaceRoot(root: string): boolean {
  return (
    root.startsWith('/workspace/.shuttle/') &&
    !root.endsWith('/') &&
    root.split('/').every((segment) => segment !== '.' && segment !== '..')
  )
}

function isText(bytes: Uint8Array): boolean {
  return !bytes.subarray(0, 8000).includes(0)
}

export async function placeFiles(
  workspace: Pick<Workspace, 'writeFile' | 'writeBytes' | 'exec'>,
  kind: 'memory' | 'container',
  root: string,
  files: readonly PlacedFile[],
): Promise<void> {
  if (!isPlaceRoot(root)) {
    throw new Error(`placeFiles: not a directory Shuttle may replace: ${root}`)
  }

  if (kind === 'memory') {
    for (const file of files) {
      const path = `${root}/${file.path}`

      await (isText(file.content)
        ? workspace.writeFile(path, new TextDecoder().decode(file.content))
        : workspace.writeBytes(path, file.content))
    }

    return
  }

  const archive = `${root}.tar`
  const incoming = `${root}.incoming`
  const [quotedRoot, quotedArchive, quotedIncoming] = [root, archive, incoming].map(shellQuote)

  await workspace.writeBytes(archive, packTar(files))

  const unpacked = await workspace.exec(
    [
      `rm -rf ${quotedIncoming}`,
      `mkdir -p ${quotedIncoming}`,
      `tar -xf ${quotedArchive} -C ${quotedIncoming}`,
      `rm -rf ${quotedRoot}`,
      `mv ${quotedIncoming} ${quotedRoot}`,
      `rm -f ${quotedArchive}`,
    ].join(' && '),
    { timeoutMs: PLACE_TIMEOUT_MS },
  )

  if (unpacked.exitCode !== 0) {
    throw new Error(`placeFiles: ${unpacked.stderr.trim().slice(0, 500)}`)
  }
}
