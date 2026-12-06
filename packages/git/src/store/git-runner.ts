import { gitAuthEnv, type GitCredential } from '../git-auth'
import type { ChangesetFile } from '../github/git-data'
import type { StoreCommit, StoreDiffFile, StoreReader, StoreTreeEntry } from './port'

/**
 * Plain git, run somewhere that has it, as a way to read and write a store that has no API: a
 * sandbox, or a process on a host's own machine. A host hands Shuttle a runner; Shuttle keeps a
 * bare cache per remote under its `root`, fetches what it reads into it, and builds published
 * commits there.
 */

export interface GitRunResult {
  readonly exitCode: number
  readonly stdout: Uint8Array
  readonly stderr: string
}

export interface GitRunner {
  /** A directory the runner keeps between calls, where Shuttle's caches go. */
  readonly root: string
  /**
   * Runs `git` with `args`, with `env` added to its environment and `stdin` as its input. The
   * arguments never carry a credential: one reaches git only through `env`.
   */
  git(
    args: readonly string[],
    options?: { readonly env?: Readonly<Record<string, string>>; readonly stdin?: Uint8Array },
  ): Promise<GitRunResult>
}

const SHA = /^[0-9a-f]{40}$/

const decoder = new TextDecoder()
const encoder = new TextEncoder()

/** The cache directory for a remote: one per URL, named by a digest so any URL fits. */
async function cacheOf(runner: GitRunner, url: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(url))
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

  return `${runner.root}/stores/${hex.slice(0, 24)}.git`
}

/** Runs git and returns what it printed, or throws with what it said on failure. */
async function must(
  runner: GitRunner,
  args: readonly string[],
  options?: { readonly env?: Readonly<Record<string, string>>; readonly stdin?: Uint8Array },
): Promise<Uint8Array> {
  const result = await runner.git(args, options)

  if (result.exitCode !== 0) {
    const said = result.stderr.trim()

    throw new Error(
      `git ${args.join(' ')} failed: ${said === '' ? `exit ${result.exitCode}` : said}`,
    )
  }

  return result.stdout
}

/** Caches being made, per runner, so two reads at once never make the same one twice. */
const making = new WeakMap<GitRunner, Map<string, Promise<void>>>()

/** Makes the bare cache at `dir` unless it is there already. */
function makeCache(runner: GitRunner, dir: string): Promise<void> {
  const mine = making.get(runner) ?? new Map<string, Promise<void>>()

  making.set(runner, mine)

  const started =
    mine.get(dir) ??
    (async () => {
      const there = await runner.git(['--git-dir', dir, 'rev-parse', '--git-dir'])

      if (there.exitCode !== 0) {
        await must(runner, ['init', '--bare', '--quiet', dir])
      }
    })()

  mine.set(dir, started)

  // A failed attempt is not remembered, so the next read tries again.
  started.catch(() => mine.delete(dir))

  return started
}

/** A bare cache for `remote` on `runner`, made when it is first used. */
async function openCache(runner: GitRunner, remote: GitCredential) {
  const dir = await cacheOf(runner, remote.url)
  const env = gitAuthEnv([remote])

  await makeCache(runner, dir)

  const git = (
    args: readonly string[],
    options?: { readonly env?: Readonly<Record<string, string>>; readonly stdin?: Uint8Array },
  ) => runner.git(['--git-dir', dir, ...args], options)

  const has = async (sha: string) =>
    (await git(['cat-file', '-e', `${sha}^{commit}`])).exitCode === 0

  /** The commit `ref` names on the remote, without fetching it. */
  const resolve = async (ref: string): Promise<string | null> => {
    if (SHA.test(ref)) {
      return ref
    }

    const listed = await runner.git(['ls-remote', remote.url, ref], { env })

    if (listed.exitCode !== 0) {
      throw new Error(`could not read ${ref}: ${listed.stderr.trim()}`)
    }

    for (const line of decoder.decode(listed.stdout).split('\n')) {
      const [sha = '', name = ''] = line.split('\t')

      if (name === ref && SHA.test(sha)) {
        return sha
      }
    }

    return null
  }

  /** `ref`'s commit, fetched into the cache. Null when the remote has no such ref or commit. */
  const fetched = async (ref: string): Promise<string | null> => {
    const sha = await resolve(ref)

    if (sha === null) {
      return null
    }

    if (await has(sha)) {
      return sha
    }

    const fetch = await git(['fetch', '--quiet', '--no-tags', '--depth', '1', remote.url, sha], {
      env,
    })

    return fetch.exitCode === 0 && (await has(sha)) ? sha : null
  }

  return { dir, env, git, resolve, fetched }
}

/** The fields of a raw commit object. */
function parseCommit(sha: string, raw: string): StoreCommit {
  const parents: string[] = []
  let committedAt: number | null = null

  for (const line of raw.split('\n')) {
    if (line === '') {
      break
    }

    if (line.startsWith('parent ')) {
      parents.push(line.slice('parent '.length))
    }

    const committer = /^committer .* (\d+) [+-]\d{4}$/.exec(line)

    if (committer?.[1] !== undefined) {
      committedAt = Number(committer[1]) * 1000
    }
  }

  return { sha, parents, committedAt }
}

/** A reader over `remote` that fetches what it reads into a cache on `runner`. */
export function gitReader(runner: GitRunner, remote: GitCredential): StoreReader {
  const cache = openCache(runner, remote)

  return {
    async head(ref) {
      const { fetched, resolve } = await cache

      return SHA.test(ref) ? fetched(ref) : resolve(ref)
    },

    async commit(sha) {
      const { fetched, git } = await cache
      const found = await fetched(sha)

      if (found === null) {
        return null
      }

      const raw = await git(['cat-file', 'commit', found])

      return raw.exitCode === 0 ? parseCommit(found, decoder.decode(raw.stdout)) : null
    },

    async tree(ref) {
      const { fetched, git } = await cache
      const sha = await fetched(ref)

      if (sha === null) {
        return null
      }

      const listed = await git(['ls-tree', '-r', '-z', '--long', sha])

      if (listed.exitCode !== 0) {
        return null
      }

      const entries: StoreTreeEntry[] = []

      for (const record of decoder.decode(listed.stdout).split('\0')) {
        const tab = record.indexOf('\t')
        const [mode = '', type = '', , size = ''] = record.slice(0, tab).split(/ +/)

        if (tab > 0 && type === 'blob') {
          entries.push({
            path: record.slice(tab + 1),
            mode,
            size: size === '-' ? null : Number(size),
          })
        }
      }

      return entries
    },

    async file(ref, path) {
      const { fetched, git } = await cache
      const sha = await fetched(ref)

      if (sha === null) {
        return null
      }

      const blob = await git(['cat-file', 'blob', `${sha}:${path}`])

      return blob.exitCode === 0 ? blob.stdout : null
    },

    async diff(base, head, paths) {
      const { fetched, git } = await cache
      const from = await fetched(base)
      const to = await fetched(head)

      if (from === null || to === null) {
        throw new Error(`could not read ${from === null ? base : head}`)
      }

      const limit = paths === undefined ? [] : ['--', ...paths]
      const names = await git(['diff', '--no-renames', '--name-status', '-z', from, to, ...limit])

      if (names.exitCode !== 0) {
        throw new Error(`could not compare ${base} with ${head}: ${names.stderr.trim()}`)
      }

      const tokens = decoder
        .decode(names.stdout)
        .split('\0')
        .filter((token) => token !== '')

      const files: StoreDiffFile[] = []

      for (let index = 0; index + 1 < tokens.length; index += 2) {
        const code = tokens[index] ?? ''
        const path = tokens[index + 1] ?? ''
        const patch = await git(['diff', '--no-renames', from, to, '--', path])

        files.push({
          path,
          status: code.startsWith('A') ? 'added' : code.startsWith('D') ? 'deleted' : 'modified',
          patch: decoder.decode(patch.stdout),
        })
      }

      return files
    },
  }
}

/** A path as `git fast-import` reads one: quoted when it holds what would end or confuse it. */
function importPath(path: string): string {
  return /^["\s]|[\n\\"]/.test(path)
    ? `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')}"`
    : path
}

/** A `data` block: the byte count, then the bytes. */
function dataBlock(text: string): string {
  return `data ${encoder.encode(text).byteLength}\n${text}\n`
}

export interface GitPublishInput {
  readonly baseSha: string
  readonly branch: string
  /** Where `branch` is now; null when it must not exist. */
  readonly expected: string | null
  readonly files: readonly ChangesetFile[]
  readonly message: string
  readonly author: { readonly name: string; readonly email: string }
}

/**
 * One commit of `files` on `baseSha`, pushed to `refs/heads/<branch>` on `remote` with a lease on
 * where the branch is (`expected`, or absent), so no other write is ever overwritten. The commit
 * is built in the cache with `git fast-import`, in one process.
 */
export async function gitPublish(
  runner: GitRunner,
  remote: GitCredential,
  input: GitPublishInput,
): Promise<{ readonly sha: string; readonly treeSha: string }> {
  const { dir, fetched, git, env } = await openCache(runner, remote)

  if ((await fetched(input.baseSha)) === null) {
    throw new Error(`the store has no commit ${input.baseSha}`)
  }

  const scratch = `refs/shuttle/publish/${crypto.randomUUID()}`
  const when = `${Math.floor(Date.now() / 1000)} +0000`
  const who = `${input.author.name} <${input.author.email}>`

  const stream = [
    `commit ${scratch}\n`,
    `author ${who} ${when}\n`,
    `committer ${who} ${when}\n`,
    dataBlock(input.message),
    `from ${input.baseSha}\n`,
    ...input.files.map((file) =>
      file.status === 'deleted' || file.content === null
        ? `D ${importPath(file.path)}\n`
        : `M ${file.mode ?? '100644'} inline ${importPath(file.path)}\n${dataBlock(file.content)}`,
    ),
    '\ndone\n',
  ].join('')

  const read = async (args: readonly string[]) =>
    decoder.decode(await must(runner, ['--git-dir', dir, ...args])).trim()

  await must(runner, ['--git-dir', dir, 'fast-import', '--quiet', '--done'], {
    stdin: encoder.encode(stream),
  })

  try {
    const sha = await read(['rev-parse', scratch])
    const treeSha = await read(['rev-parse', `${scratch}^{tree}`])
    const target = `refs/heads/${input.branch}`

    const pushed = await git(
      [
        'push',
        '--quiet',
        '--no-verify',
        `--force-with-lease=${target}:${input.expected ?? ''}`,
        remote.url,
        `${sha}:${target}`,
      ],
      { env },
    )

    if (pushed.exitCode !== 0) {
      throw new Error(`could not publish ${input.branch}: ${pushed.stderr.trim()}`)
    }

    return { sha, treeSha }
  } finally {
    await git(['update-ref', '-d', scratch])
  }
}
