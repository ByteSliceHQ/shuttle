import { Effect, Result, Schema, SchemaTransformation } from 'effect'

/**
 * One repository a session works in, the same record whichever host it comes from and wherever
 * the repository lives. Every path, branch and ref Shuttle makes for it uses `dir`; every lookup
 * uses `id`. Shuttle never derives a store name, an organization or a token from it: a host that
 * hands Shuttle a `RepoRef` answers for those through its ports.
 */

/** GitHub: a repository Shuttle reads and changes through GitHub. */
export interface GithubRepoOrigin {
  readonly kind: 'github'
  readonly owner: string
  readonly name: string
  /** GitHub's numeric repository id as text, when the host knows it. */
  readonly repositoryId: string | null
  /** The GitHub App installation, when the host's GitAccess needs it. */
  readonly installationId: number | null
}

export type RepoOrigin =
  | GithubRepoOrigin
  /** It lives only in its store: `store` is where it is read and where changes go. */
  | { readonly kind: 'store' }
  /** The seeded demo repository of a session with nowhere to work. */
  | { readonly kind: 'demo' }

export interface RepoRef {
  /** The host's stable id. ^[A-Za-z0-9_-]{1,64}$. Unique in a session. */
  readonly id: string
  /**
   * Checkout directory and the repository's part of every path, branch and ref.
   * ^[a-z0-9][a-z0-9._-]{0,62}$, not ending in ".lock", no "..". Unique in a session.
   */
  readonly dir: string
  /** What people read. 1..200 characters. */
  readonly label: string
  readonly defaultBranch: string
  readonly private: boolean
  readonly origin: RepoOrigin
  /**
   * Where the repository's session work is kept (and, for origin `store`, the repository itself):
   * the host's name for it in its git store, handed back to the store port (`StoreAccess`), which
   * answers its remote, credential and reads. Any git host can be behind it. Null: none.
   */
  readonly store: { readonly repoName: string } | null
  /** Opaque to Shuttle; handed back to the host's ports. ≤ 200 characters. */
  readonly hostRef: string | null
}

export const REPO_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
export const REPO_DIR_PATTERN = /^[a-z0-9][a-z0-9._-]{0,62}$/

/** Whether `dir` can be a checkout directory and a part of a git ref. */
export function isRepoDir(dir: string): boolean {
  return REPO_DIR_PATTERN.test(dir) && !dir.endsWith('.lock') && !dir.includes('..')
}

const GithubOriginSchema = Schema.Struct({
  kind: Schema.Literal('github'),
  owner: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  repositoryId: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/))),
  installationId: Schema.NullOr(Schema.Finite),
})

export const RepoOriginSchema = Schema.Union([
  GithubOriginSchema,
  Schema.Struct({ kind: Schema.Literal('store') }),
  Schema.Struct({ kind: Schema.Literal('demo') }),
])

export const RepoRefSchema = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(REPO_ID_PATTERN)),
  dir: Schema.String.check(
    Schema.isPattern(REPO_DIR_PATTERN),
    Schema.makeFilter((dir: string) =>
      isRepoDir(dir) ? undefined : 'a directory may not end in ".lock" or hold ".."',
    ),
  ),
  label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  defaultBranch: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
  private: Schema.Boolean,
  origin: RepoOriginSchema,
  store: Schema.NullOr(
    Schema.Struct({
      repoName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
    }),
  ),
  hostRef: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))),
}) satisfies Schema.Codec<RepoRef>

export class RepoRefInvalid extends Schema.TaggedError<RepoRefInvalid>()('RepoRefInvalid', {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason
  }
}

const RepoRefListSchema = Schema.Array(RepoRefSchema)

/** Every entry decoded, or the first reason one is not a repository. Duplicates are refused. */
function checkRepoRefs(
  repos: readonly RepoRef[],
): Effect.Effect<readonly RepoRef[], RepoRefInvalid> {
  const ids = new Set<string>()
  const dirs = new Set<string>()

  for (const repo of repos) {
    if (ids.has(repo.id)) {
      return Effect.fail(
        new RepoRefInvalid({ reason: `two repositories have the id "${repo.id}"` }),
      )
    }

    if (dirs.has(repo.dir)) {
      return Effect.fail(
        new RepoRefInvalid({ reason: `two repositories have the directory "${repo.dir}"` }),
      )
    }

    ids.add(repo.id)
    dirs.add(repo.dir)
  }

  return Effect.succeed(repos)
}

/** Decodes a list, failing on a duplicate `id` or `dir`. Never drops an entry. */
export const decodeRepoRefs = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- SAFETY: this is the decoder at the boundary; `RepoRefListSchema` parses the input before anything reads it.
  input: unknown,
): Effect.Effect<readonly RepoRef[], RepoRefInvalid> =>
  Schema.decodeUnknownEffect(RepoRefListSchema)(input).pipe(
    Effect.mapError((cause) => new RepoRefInvalid({ reason: cause.message })),
    Effect.flatMap(checkRepoRefs),
  )

/** `decodeRepoRefs` for promise code: the list, or a thrown `RepoRefInvalid`. */
export function decodeRepoRefsSync(repos: readonly RepoRef[]): readonly RepoRef[] {
  const result = Effect.runSync(Effect.result(decodeRepoRefs(repos)))

  if (Result.isFailure(result)) {
    throw result.failure
  }

  return result.success
}

const decodeRepoRefOption = Schema.decodeUnknownOption(RepoRefSchema)

/**
 * The six-field GitHub record Shuttle persisted in releases before `RepoRef` (an installation id,
 * owner, name, `owner/name`, default branch and visibility). It is read, never written.
 */
const LegacyGithubRepoSchema = Schema.Struct({
  installationId: Schema.Finite,
  owner: Schema.String,
  name: Schema.String,
  fullName: Schema.String,
  defaultBranch: Schema.String,
  private: Schema.Boolean,
})

const decodeLegacyOption = Schema.decodeUnknownOption(LegacyGithubRepoSchema)

/** `value` with every character an id may not hold replaced by `_`, at most `max` long. */
function idSafe(value: string, max: number): string {
  return value.replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, max)
}

/**
 * A checkout directory for a repository called `name`: lower case, only the characters a
 * directory may hold, at most 63 long. Hosts that link GitHub repositories by name use it.
 */
export function repoDirOf(name: string): string {
  const dir = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/g, '-')
    .replaceAll('..', '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 63)
    .replace(/\.lock$/, '-lock')

  return dir === '' ? 'repo' : dir
}

/**
 * The record Shuttle persisted before `RepoRef` read as a GitHub `RepoRef`: id
 * `github-<owner>--<name>`, dir `<name>`, label `<owner>/<name>`, store null, hostRef null. Null for
 * anything else. Characters an id or a directory may not hold are replaced, and the directory is
 * lower case.
 */
export const repoRefFromLegacy = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- SAFETY: this reads persisted data of an older release; `LegacyGithubRepoSchema` parses it before anything reads it.
  value: unknown,
): RepoRef | null => {
  const legacy = decodeLegacyOption(value)

  if (legacy._tag === 'None' || legacy.value.fullName === '') {
    return null
  }

  const { installationId, owner, name, defaultBranch } = legacy.value

  if (owner === '' || name === '') {
    return null
  }

  return {
    id: idSafe(`github-${owner}--${name}`, 64),
    dir: repoDirOf(name),
    label: `${owner}/${name}`.slice(0, 200),
    defaultBranch: defaultBranch === '' ? 'main' : defaultBranch,
    private: legacy.value.private,
    origin: { kind: 'github', owner, name, repositoryId: null, installationId },
    store: null,
    hostRef: null,
  }
}

/**
 * A repository as it was persisted: a `RepoRef`, or the record of an older release. Null for
 * anything else. Every reader of stored or replayed repositories goes through this.
 */
export const readRepoRef = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- SAFETY: this reads persisted data; `RepoRefSchema` and `repoRefFromLegacy` parse it before anything reads it.
  value: unknown,
): RepoRef | null => {
  const decoded = decodeRepoRefOption(value)

  return decoded._tag === 'Some' ? decoded.value : repoRefFromLegacy(value)
}

/** A legacy record read as a `RepoRef`, for a schema that holds a decoded legacy record already. */
function fromLegacy(legacy: typeof LegacyGithubRepoSchema.Type): RepoRef {
  return (
    repoRefFromLegacy(legacy) ?? {
      ...DEMO_REPO,
      label: legacy.fullName === '' ? 'demo' : legacy.fullName.slice(0, 200),
    }
  )
}

/** A `RepoRef` written back in the legacy shape. Only ever asked of one decoded from it. */
function toLegacy(repo: RepoRef): typeof LegacyGithubRepoSchema.Type {
  const origin = githubOrigin(repo)

  return {
    installationId: origin?.installationId ?? 0,
    owner: origin?.owner ?? '',
    name: origin?.name ?? repo.dir,
    fullName: githubFullName(repo) ?? '',
    defaultBranch: repo.defaultBranch,
    private: repo.private,
  }
}

/**
 * A repository as stored state may hold it, decoded to a `RepoRef`: a `RepoRef`, or the record of
 * an earlier release, read as `repoRefFromLegacy` reads it. Its type is `RepoRef`.
 */
export const StoredRepoSchema = Schema.Union([
  RepoRefSchema,
  LegacyGithubRepoSchema.pipe(
    Schema.decodeTo(
      RepoRefSchema,
      SchemaTransformation.transform({ decode: fromLegacy, encode: toLegacy }),
    ),
  ),
])

/** The seeded demo repository of a session with nowhere to work. */
export const DEMO_REPO: RepoRef = {
  id: 'demo',
  dir: 'demo',
  label: 'demo',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'demo' },
  store: null,
  hostRef: null,
}

export const isDemoRepo = (repo: RepoRef): boolean => repo.origin.kind === 'demo'

/** The repository's GitHub origin, or null when it is not on GitHub. */
export function githubOrigin(repo: RepoRef): GithubRepoOrigin | null {
  return repo.origin.kind === 'github' ? repo.origin : null
}

/** `owner/name` of a repository on GitHub, or null for one that is not. */
export function githubFullName(repo: RepoRef): string | null {
  const origin = githubOrigin(repo)

  return origin === null ? null : `${origin.owner}/${origin.name}`
}

/**
 * The repository of `repos` a caller names: by id first, then by directory. Callers that name a
 * repository on GitHub by `owner/name`, or by the label they were shown, are matched too, for
 * agents that read a name from a pull request or a prompt.
 */
export function findRepo(repos: readonly RepoRef[], name: string): RepoRef | undefined {
  return (
    repos.find((repo) => repo.id === name) ??
    repos.find((repo) => repo.dir === name) ??
    repos.find((repo) => githubFullName(repo) === name) ??
    repos.find((repo) => repo.label === name)
  )
}
