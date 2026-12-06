import { z } from 'zod'

/**
 * One repository a session works in, as the HTTP contract carries it: the zod twin of `RepoRef`
 * in `@shuttle/core/repo-ref`. The two must accept the same values.
 */
export const RepoOriginZ = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('github'),
    owner: z.string().min(1).max(100),
    name: z.string().min(1).max(100),
    /** GitHub's numeric repository id as text, when the host knows it. */
    repositoryId: z
      .string()
      .regex(/^[0-9]{1,20}$/)
      .nullable(),
    /** The GitHub App installation, when the host's GitAccess needs it. */
    installationId: z.number().nullable(),
  }),
  /** It lives only in its store. */
  z.object({ kind: z.literal('store') }),
  /** The seeded demo repository of a session with nowhere to work. */
  z.object({ kind: z.literal('demo') }),
])
export type RepoOriginZ = z.infer<typeof RepoOriginZ>

export const RepoRefZ = z.object({
  /** The host's stable id. Unique in a session. */
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  /** Checkout directory and the repository's part of every path, branch and ref. */
  dir: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,62}$/)
    .refine((dir) => !dir.endsWith('.lock') && !dir.includes('..'), {
      message: 'a directory may not end in ".lock" or hold ".."',
    }),
  /** What people read. */
  label: z.string().min(1).max(200),
  defaultBranch: z.string().min(1).max(255),
  private: z.boolean(),
  origin: RepoOriginZ,
  /** The host's name for the repository in its git store, which keeps session work. Null: none. */
  store: z.object({ repoName: z.string().min(1).max(255) }).nullable(),
  /** Opaque to Shuttle; handed back to the host's ports. */
  hostRef: z.string().max(200).nullable(),
})
export type RepoRefZ = z.infer<typeof RepoRefZ>

/** `value` with every character an id may not hold replaced by `_`, at most `max` long. */
function idSafe(value: string, max: number): string {
  return value.replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, max)
}

/** A checkout directory for a repository called `name`, as `repoDirOf` in `@shuttle/core` makes one. */
function dirOf(name: string): string {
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
 * A repository as something stored by an earlier release may hold it: a `RepoRef`, or the GitHub
 * record it replaced, read as `repoRefFromLegacy` in `@shuttle/core` reads it. Either parses to a
 * `RepoRef`.
 */
export const StoredRepoZ = z.union([
  RepoRefZ,
  z
    .object({
      installationId: z.number(),
      owner: z.string().min(1),
      name: z.string().min(1),
      fullName: z.string().min(1),
      defaultBranch: z.string(),
      private: z.boolean(),
    })
    .transform((legacy): RepoRefZ => ({
      id: idSafe(`github-${legacy.owner}--${legacy.name}`, 64),
      dir: dirOf(legacy.name),
      label: `${legacy.owner}/${legacy.name}`.slice(0, 200),
      defaultBranch: legacy.defaultBranch === '' ? 'main' : legacy.defaultBranch,
      private: legacy.private,
      origin: {
        kind: 'github',
        owner: legacy.owner,
        name: legacy.name,
        repositoryId: null,
        installationId: legacy.installationId,
      },
      store: null,
      hostRef: null,
    })),
])
