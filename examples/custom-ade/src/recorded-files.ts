import type { ReplayEvent, ReplayRequest } from '@shuttle/react'

/**
 * The files the recorded session worked on, for a page with no sandbox behind it: two repositories,
 * two commits, a pull request, and work not committed yet.
 */

interface RecordedFile {
  /** What it held when the session started. Null for one the session added. */
  readonly was: string | null
  /** What it holds now. */
  readonly now: string
  /** The commit it was last changed in. Null while it is in none. */
  readonly commit: string | null
}

const START = '3f1c2a90b7d4e5561122aa77bb88cc99dd00ee11'
const LIMITED = '8a41d07c55e2f3b9906611ccdd22ee33ff44aa55'
const CONFIGURED = 'c90e7b12f84a6d3355aa1100bb22cc33dd44ee66'
const BRANCH = 'rate-limit-signup'

const signup = (limited: boolean) => `import { config${limited ? ', limits' : ''} } from '../config'
${limited ? "import { allow } from '../lib/rate-limit'\n" : ''}import { redis } from '../lib/redis'

export async function signup(request: Request): Promise<Response> {
${
  limited
    ? `  if (!(await allow(redis(), \`signup:\${addressOf(request)}\`, limits.signup))) {
    return tooManyRequests(limits.signup.windowSeconds)
  }

`
    : ''
}  const body = await request.json()

  return Response.json(await createAccount(body, config), { status: 201 })
}
`

const store = {
  'store/README.md': { was: '# Store\n', now: '# Store\n', commit: null },
  'store/src/config.ts': {
    was: "export const config = {\n  region: 'eu',\n}\n",
    now: `export const limits = {
  signup: { max: envNumber('SIGNUP_LIMIT', 5), windowSeconds: 60 },
  login: { max: envNumber('LOGIN_LIMIT', 10), windowSeconds: 60 },
} satisfies Record<string, Limit>

export const config = {
  region: 'eu',
}
`,
    commit: CONFIGURED,
  },
  'store/src/lib/rate-limit.ts': {
    was: null,
    now: `import type { Redis } from './redis'

export interface Limit {
  readonly max: number
  readonly windowSeconds: number
}

/** Counts one attempt for \`key\`, and says whether it is within the limit. */
export async function allow(redis: Redis, key: string, limit: Limit): Promise<boolean> {
  const count = await redis.incr(key)

  if (count === 1) {
    await redis.expire(key, limit.windowSeconds)
  }

  return count <= limit.max
}
`,
    commit: LIMITED,
  },
  'store/src/lib/redis.ts': {
    was: 'export const redis = () => client\n',
    now: 'export const redis = () => client\n',
    commit: null,
  },
  'store/src/routes/signup.ts': { was: signup(false), now: signup(true), commit: LIMITED },
  'store/test/signup.test.ts': {
    was: "describe('signup', () => {})\n",
    now: `describe('signup', () => {
  test('refuses the sixth attempt in a minute', async () => {
    const store = fakeRedis()

    expect((await sixth(store)).status).toBe(429)
  })
})
`,
    // The last of it is not committed.
    commit: null,
  },
} satisfies Record<string, RecordedFile>

const docs = {
  'docs/limits.md': {
    was: null,
    now: '# Limits\n\nSignup takes five attempts a minute for each address.\n',
    commit: null,
  },
  'docs/README.md': { was: '# Docs\n', now: '# Docs\n', commit: null },
} satisfies Record<string, RecordedFile>

const files = new Map<string, RecordedFile>(Object.entries({ ...store, ...docs }))

const commits = [
  {
    sha: CONFIGURED,
    subject: 'Make the limit configurable for each route',
    at: Date.now() - 4 * 60_000,
    branches: [BRANCH],
  },
  {
    sha: LIMITED,
    subject: 'Limit signup to five attempts a minute',
    at: Date.now() - 22 * 60_000,
    branches: [],
  },
]

/** Whether a comparison counts a file's changes, by the commit they are in. */
function counts(against: string, commit: string | null): boolean {
  if (against === 'uncommitted') {
    return commit === null
  }

  if (against === `ref:${LIMITED}`) {
    return commit !== LIMITED
  }

  return against === `ref:${CONFIGURED}`
    ? commit === null
    : !(against.startsWith('range:') && commit === null)
}

function repository(name: string, held: Readonly<Record<string, RecordedFile>>, asked: string) {
  const against = asked === '' ? 'session' : asked
  const unknown = against === 'ref:gone'
  const own = name === 'store'

  return {
    name,
    fullName: own ? 'acme/store' : null,
    defaultBranch: 'main',
    files: Object.keys(held).map((path) => path.slice(name.length + 1)),
    changes: unknown
      ? []
      : Object.entries(held)
          .filter(([, file]) => file.was !== file.now && counts(against, file.commit))
          .map(([path, file]) => ({
            path: path.slice(name.length + 1),
            status: file.was === null ? 'A' : 'M',
          })),
    head: { branch: own ? BRANCH : 'main', sha: own ? CONFIGURED : START },
    dirty: true,
    sessionBaseSha: START,
    commits: own ? commits : [],
    comparison: {
      against,
      baseSha: unknown ? null : START,
      baseMode: unknown ? null : 'merge-base',
      headSha: against.startsWith('range:') ? CONFIGURED : null,
      error: unknown ? 'GitHub has no branch called gone.' : null,
    },
  }
}

/** What the sandbox would have answered about its files. */
export function recordedFiles({ method, path, query }: ReplayRequest): object | undefined {
  const asked = method === 'GET' ? /\/sandbox\/(\w+)$/.exec(path)?.[1] : undefined
  const from = { source: 'sandbox', savedAt: null }

  switch (asked) {
    case 'workspace':
      return {
        ...from,
        working: false,
        holderId: null,
        repos: [
          repository('store', store, query.get('against[store]') ?? ''),
          repository('docs', docs, query.get('against[docs]') ?? ''),
        ],
        strays: [{ path: '/workspace/notes', files: 2 }],
      }

    case 'file': {
      const name = query.get('path') ?? ''
      const file = files.get(name)

      return file === undefined
        ? undefined
        : { ...from, path: name, content: query.get('version') === 'base' ? file.was : file.now }
    }

    case 'branches':
      return {
        branches: [
          { name: 'main', remote: true },
          { name: BRANCH, remote: false },
        ],
      }

    case undefined:
    default:
      return undefined
  }
}

/** The pull request the session opened, as the pull inbox records it. */
export function recordedPull(sessionId: string): ReplayEvent[] {
  const pull = { fullName: 'acme/store', number: 128 }

  return [
    {
      at: 0,
      type: 'pulls.pull.upserted',
      payload: {
        ...pull,
        installationId: 1,
        title: 'Limit how often an address can sign up',
        body: '',
        url: 'https://github.com/acme/store/pull/128',
        state: 'open',
        draft: false,
        author: { login: 'you', avatarUrl: '' },
        headRef: BRANCH,
        headSha: CONFIGURED,
        baseRef: 'main',
        baseSha: START,
        additions: 34,
        deletions: 2,
        reviewDecision: 'none',
        checkRollup: 'passing',
        updatedAt: Date.now(),
        isFork: false,
        stack: null,
      },
    },
    {
      at: 0,
      type: 'pulls.pull.linked',
      payload: { ...pull, runId: sessionId, role: 'author', threadId: '' },
    },
  ]
}
