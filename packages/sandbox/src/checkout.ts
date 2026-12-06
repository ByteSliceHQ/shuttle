import { gitAuthEnv } from '@shuttle/git/git-auth'

import { shellQuote, timedBashArgv } from './exec-argv'
import type { SandboxHost } from './host'
import { orElse } from './text'

/**
 * Working copies of git repositories on a sandbox host, at the paths asked for. Sessions check out
 * their repositories with this, and a host application can use it for any other machine it runs
 * on a `SandboxHost`.
 *
 * Each repository's credential reaches git only through the environment of the one command that
 * checks it out (`gitAuthEnv`): never on a command line, in a URL, or in the checkout's config.
 */

export interface CheckoutRepo {
  /** A smart-HTTP URL. It never holds a credential, and is kept as the checkout's `origin`. */
  readonly url: string
  /** Sent with every request to the URL's origin, such as `Authorization`. */
  readonly headers: Readonly<Record<string, string>>
  /**
   * The branch to check out. With `commit`, the local branch of this name points at that commit;
   * without one, at the branch's head. Null: the commit is checked out detached.
   */
  readonly branch: string | null
  /** The commit to check out. Null: the branch's head. One of the two is needed. */
  readonly commit: string | null
  /** Where the working copy goes, relative to the root: no `..`, not absolute. */
  readonly path: string
  /** `shallow` fetches only the commit checked out; `full`, its whole history. */
  readonly depth: 'shallow' | 'full'
  /** Whether submodules are checked out too, at the same depth. */
  readonly submodules: boolean
  /** Whether large files kept with Git LFS are downloaded. It needs `git-lfs` on the host. */
  readonly lfs: boolean
  /**
   * Other URLs the same repository may have been cloned from. A working copy already at `path`
   * from one of them is kept and pointed at `url`; one from anywhere else is moved aside.
   */
  readonly formerUrls?: readonly string[]
}

export interface CheckoutOptions {
  /** The absolute directory `path` is under. Default `/workspace`. */
  readonly root?: string
  /** Longest one repository's checkout may take. Default ten minutes. */
  readonly timeoutMs?: number
}

export interface CheckedOut {
  /** The working copy's absolute path. */
  readonly path: string
  /** The commit checked out. */
  readonly commit: string
}

/** Why a repository could not be checked out. */
export class CheckoutError extends Error {
  constructor(
    /** The working copy's absolute path. */
    readonly path: string,
    /** The commit that was asked for and could not be fetched, when that is why. */
    readonly missingCommit: string | null,
    detail: string,
  ) {
    super(
      missingCommit === null
        ? `Could not check out ${path}: ${detail}`
        : `Could not check out ${path}: the repository has no commit ${missingCommit}`,
    )

    this.name = 'CheckoutError'
  }
}

const DEFAULT_TIMEOUT_MS = 600_000

/** The exit code the script ends with when the commit asked for cannot be fetched. */
const NO_COMMIT_EXIT = 64

/** The exit code of a git command, run directly with no shell. */
async function gitExit(host: SandboxHost, args: readonly string[]): Promise<number> {
  return (await (await host.exec(['git', ...args])).output()).exitCode
}

/**
 * Whether the working copy at `target` exists and does not hold `sha`, asked of git by exit code
 * alone (`rev-parse --git-dir`, `cat-file -e`), so the answer never depends on git's wording,
 * language or version. A checkout that failed before a working copy existed is not this.
 */
async function lacksCommit(host: SandboxHost, target: string, sha: string): Promise<boolean> {
  if ((await gitExit(host, ['-C', target, 'rev-parse', '--git-dir'])) !== 0) {
    return false
  }

  return (await gitExit(host, ['-C', target, 'cat-file', '-e', `${sha}^{commit}`])) !== 0
}

/** `path` checked: relative, with no empty, `.` or `..` part. */
function safePath(path: string): string {
  const parts = path.split('/')

  if (path.startsWith('/') || parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`a checkout path must be relative and plain, not "${path}"`)
  }

  return path
}

/**
 * Shell that makes an existing checkout at `target` safe to fetch `url` into. The same repository
 * cloned from somewhere else (one of `formerUrls`) stays where it is and is pointed at `url`:
 * work may depend on it. A checkout of some other repository there is moved to `aside`.
 */
export function settleOriginScript(input: {
  readonly target: string
  readonly cloneUrl: string
  readonly sameRepo: readonly string[]
  readonly aside: string
}): string {
  const target = shellQuote(input.target)
  const cloneUrl = shellQuote(input.cloneUrl)
  const parent = shellQuote(input.aside.slice(0, input.aside.lastIndexOf('/')))

  const same =
    input.sameRepo.length === 0
      ? []
      : [
          `${input.sameRepo.map(shellQuote).join('|')}) git -C ${target} remote set-url origin ${cloneUrl};;`,
        ]

  return [
    `origin=$(git -C ${target} config --get remote.origin.url 2>/dev/null || true);`,
    `if [ -d ${target}/.git ] && [ "$origin" != ${cloneUrl} ]; then`,
    `case "$origin" in`,
    ...same,
    `*) mkdir -p ${parent} && mv ${target} ${shellQuote(input.aside)}-$(date +%s);;`,
    `esac;`,
    `fi`,
  ].join(' ')
}

/** The script that checks out one repository at `target` and prints the commit it is on. */
export function checkoutScript(repo: CheckoutRepo, target: string, aside: string): string {
  const quoted = shellQuote(target)
  const cloning = shellQuote(`${target}.cloning`)
  const url = shellQuote(repo.url)
  const shallow = repo.depth === 'shallow' ? ' --depth 1' : ''
  const branch = repo.branch === '' ? null : repo.branch
  const commit = repo.commit === '' ? null : repo.commit
  const git = `git -C ${quoted}`
  // A full checkout of a clone that was shallow fetches the rest of its history.
  const deepen = repo.depth === 'full' ? ' $([ -f .git/shallow ] && echo --unshallow)' : ''

  const fresh = [
    `mkdir -p "$(dirname ${quoted})" && rm -rf ${cloning}`,
    branch === null
      ? `git init -q ${cloning} && git -C ${cloning} remote add origin ${url}`
      : `git clone -q${shallow} --branch ${shellQuote(branch)} ${url} ${cloning}`,
    // Cloned beside the target and renamed when done, so a `.git` directory at the target always
    // means a finished clone.
    `rm -rf ${quoted} && mv ${cloning} ${quoted}`,
    'fresh=1',
  ]

  const onCommit =
    commit === null
      ? []
      : [
          `if ! ${git} cat-file -e ${shellQuote(`${commit}^{commit}`)} 2>/dev/null; then`,
          `  ${git} fetch -q${shallow}${deepen} origin ${shellQuote(commit)} || exit ${NO_COMMIT_EXIT}`,
          `  ${git} cat-file -e ${shellQuote(`${commit}^{commit}`)} 2>/dev/null || exit ${NO_COMMIT_EXIT}`,
          'fi',
          branch === null
            ? `${git} checkout -q --detach ${shellQuote(commit)}`
            : `${git} checkout -q -B ${shellQuote(branch)} ${shellQuote(commit)}`,
        ]

  const onBranch =
    commit !== null || branch === null
      ? []
      : [
          'if [ -z "$fresh" ]; then',
          `  ${git} fetch -q${shallow}${deepen} origin ${shellQuote(branch)}`,
          `  ${git} checkout -q -B ${shellQuote(branch)} FETCH_HEAD`,
          'fi',
        ]

  return [
    'set -e',
    'fresh=',
    settleOriginScript({ target, cloneUrl: repo.url, sameRepo: repo.formerUrls ?? [], aside }),
    `if [ ! -d ${quoted}/.git ]; then`,
    ...fresh.map((line) => `  ${line}`),
    'fi',
    `cd ${quoted}`,
    ...onCommit,
    ...onBranch,
    ...(repo.submodules ? [`git submodule update -q --init --recursive${shallow}`] : []),
    ...(repo.lfs
      ? [
          `git lfs version >/dev/null 2>&1 || { echo 'Git LFS is not installed on this machine' >&2; exit 1; }`,
          'git lfs install --local >/dev/null && git lfs pull',
        ]
      : []),
    'echo "COMMIT $(git rev-parse HEAD)"',
  ].join('\n')
}

/**
 * Checks out each of `repos` at its path under the root, one after another, and returns where
 * each is and the commit it is on. A working copy already there is fetched into and moved, not
 * cloned again. Fails on the first repository that cannot be checked out, with a `CheckoutError`.
 */
export async function checkoutRepos(
  host: SandboxHost,
  repos: readonly CheckoutRepo[],
  options: CheckoutOptions = {},
): Promise<readonly CheckedOut[]> {
  const root = (options.root ?? '/workspace').replace(/\/+$/, '')
  const seconds = Math.ceil((options.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)
  const done: CheckedOut[] = []

  for (const repo of repos) {
    const path = safePath(repo.path)

    if ((repo.branch ?? '') === '' && (repo.commit ?? '') === '') {
      throw new Error(`a checkout of ${repo.url} names a branch or a commit`)
    }

    const target = `${root}/${path}`
    const script = checkoutScript(repo, target, `${root}/.replaced/${path}`)

    const env = { ...gitAuthEnv([repo]), GIT_TERMINAL_PROMPT: '0' }
    // Without LFS, a pointer file stays a pointer instead of failing the checkout.
    const lfsEnv = repo.lfs ? env : { ...env, GIT_LFS_SKIP_SMUDGE: '1' }
    const output = await (await host.exec(timedBashArgv(script, seconds), { env: lfsEnv })).output()

    const stdout = new TextDecoder().decode(output.stdout)
    const commit = /^COMMIT ([0-9a-f]{40})$/m.exec(stdout)?.[1]

    if (output.exitCode !== 0 || commit === undefined) {
      const missing =
        repo.commit !== null && repo.commit !== '' && (await lacksCommit(host, target, repo.commit))

      throw new CheckoutError(
        target,
        missing ? repo.commit : null,
        orElse(new TextDecoder().decode(output.stderr).trim(), `exit ${output.exitCode}`),
      )
    }

    done.push({ path: target, commit })
  }

  return done
}
