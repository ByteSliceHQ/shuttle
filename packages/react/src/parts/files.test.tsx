import { describe, expect, test } from 'bun:test'

import type { SandboxWorkspace, SandboxWorkspaceRepo } from '@shuttle/api'

import { type ArtifactTabKind, Files, OpenFile, Shuttle, useFiles, useOpenFile } from '../index'
import { memoryStorage, replayedSession, sessionEvents } from '../testing/replayed-session'

const START = '3f1c2a90b7d4e5561122aa77bb88cc99dd00ee11'
const LIMITED = '8a41d07c55e2f3b9906611ccdd22ee33ff44aa55'

const site: SandboxWorkspaceRepo = {
  name: 'site',
  fullName: 'acme/site',
  defaultBranch: 'main',
  files: ['README.md', 'src/form.ts', 'src/limit.ts'],
  changes: [
    { path: 'src/form.ts', status: 'M' },
    { path: 'src/limit.ts', status: 'A' },
  ],
  head: { branch: 'limit', sha: LIMITED },
  dirty: true,
  sessionBaseSha: START,
  commits: [{ sha: LIMITED, subject: 'Limit the form', at: 0, branches: ['limit'] }],
  comparison: {
    against: 'session',
    baseSha: START,
    baseMode: 'merge-base',
    headSha: null,
    error: null,
  },
}

const scratch: SandboxWorkspaceRepo = {
  name: 'scratch',
  fullName: null,
  defaultBranch: 'main',
  files: ['form.ts'],
  changes: [],
}

const live: SandboxWorkspace = {
  source: 'sandbox',
  holderId: null,
  repos: [site, scratch],
  strays: [{ path: '/workspace/notes', files: 2 }],
}

const draw = async (id: string, workspace?: SandboxWorkspace) =>
  replayedSession(`o-org1-${id}`, sessionEvents(), workspace)

const session = await draw('files', live)
const reading = await draw('reading')
const empty = await draw('empty', { ...live, repos: [], strays: [] })

const saved = await draw('saved', { ...live, source: 'saved', savedAt: null })

const broken = await draw('broken', {
  ...live,
  repos: [
    {
      ...site,
      changes: [],
      comparison: {
        against: 'ref:gone',
        baseSha: null,
        baseMode: null,
        headSha: null,
        error: 'GitHub has no branch called gone.',
      },
    },
  ],
})

function Known() {
  const { state, active, tabs, comparison } = useFiles()

  return [
    state,
    active ?? 'nothing open',
    ...tabs.map(({ name, folder }) => (folder === null ? name : `${name} in ${folder}`)),
    `${comparison?.count ?? 0} changed`,
  ].join(', ')
}

function Standing() {
  const { name, status, view, blocked } = useOpenFile()

  return [name, status ?? 'same', view, blocked ?? 'editable'].join(', ')
}

const known = (file?: string) =>
  session.page((id) => (
    <Files.Root id={id} file={file} render={<section />}>
      <Known />
    </Files.Root>
  ))

const strays = (readOnly: boolean) =>
  session.page((id) => (
    <Files.Root id={id} readOnly={readOnly}>
      <Files.Strays>
        {({ path, moveIn }) => `${path} ${moveIn === null ? 'stays' : 'can move'}`}
      </Files.Strays>
    </Files.Root>
  ))

const standing = (from: typeof session, file: string, readOnly = false) =>
  from.page((id) => (
    <Files.Root id={id} file={file} readOnly={readOnly}>
      <OpenFile.Root>
        <Standing />
      </OpenFile.Root>
    </Files.Root>
  ))

const artifact = (from: typeof session, kind: ArtifactTabKind = 'files') =>
  from.page((id) => <Shuttle.Artifact id={id} kind={kind} />)

describe('Files', () => {
  test('draw nothing while there is nothing to say', () => {
    const html = reading.page((id) => (
      <Files.Root id={id}>
        <Files.Source />
        <Files.Repos />
        <Files.Pulls />
        <Files.PullLink />
        <Files.Comparison />
        <Files.Compare />
        <Files.CompareAll />
        <Files.CompareError />
        <Files.Count />
        <Files.Summary />
        <Files.Unpushed />
        <Files.History />
        <Files.Tabs />
        <Files.Strays>{({ path }) => path}</Files.Strays>
        <OpenFile.Root>never</OpenFile.Root>
      </Files.Root>
    ))

    expect(html).toBe('<div data-status="loading"></div>')
  })

  test('have no look of their own', () => {
    const html = session.page((id) => (
      <Files.Root id={id} file="site/src/form.ts">
        <Files.Source />
        <Files.Repos />
        <Files.Comparison />
        <Files.Count />
        <Files.Summary />
        <Files.History />
        <Files.Filter value="all" />
        <Files.Tree />
        <Files.Tabs />
        <Files.ToggleTree />
        <Files.Search />
        <OpenFile.Root>
          <OpenFile.Status />
          <OpenFile.Note />
        </OpenFile.Root>
      </Files.Root>
    ))

    expect(html).not.toContain('class=')
    expect(html).toContain('acme/site')
    expect(html).toContain('Scratch')
    expect(html).toContain('<b>2 files</b> changed since the session started from')
    expect(html).toContain('<code data-word="ref">main</code>')
    expect(html).toContain('data-standing="start"')
    expect(html).toContain('Commit 8a41d07, Limit the form')
  })

  test('list the changed files in their folders, as a tree', () => {
    const html = session.page((id) => (
      <Files.Root id={id}>
        <Files.Tree
          row={({ node, depth }) => (
            <Files.Item>
              {depth}:{node.name}
            </Files.Item>
          )}
        />
      </Files.Root>
    ))

    expect(html).toContain('role="treeitem"')
    expect(html).toContain('0:src')
    expect(html).toContain('1:limit.ts')
    expect(html).toContain('data-status="A"')
    expect(html).not.toContain('README.md')
  })

  test('open the file they are given, and say how it stands', () => {
    expect(known()).toBe('<section data-status="ready">ready, nothing open, 2 changed</section>')
    expect(known('site/src/form.ts')).toContain('ready, site/src/form.ts, form.ts, 2 changed')
  })

  test('tell two open files with one name apart by their folders', () => {
    const kept = memoryStorage()

    kept.setItem(
      'shuttle:open-files:o-org1-files',
      JSON.stringify({ paths: ['site/src/form.ts', 'scratch/form.ts'], active: 'scratch/form.ts' }),
    )

    Object.assign(globalThis, { sessionStorage: kept })

    try {
      const html = session.page((id) => (
        <Files.Root id={id}>
          <Known />
        </Files.Root>
      ))

      expect(html).toContain('form.ts in src, form.ts in scratch')
    } finally {
      Reflect.deleteProperty(globalThis, 'sessionStorage')
    }
  })

  test('say why a comparison could not be measured, and offer the way back', () => {
    const html = broken.page((id) => (
      <Files.Root id={id} filter="changed">
        <Files.Summary />
        <Files.CompareError />
        <Files.CompareAll />
        <Files.Nothing />
      </Files.Root>
    ))

    expect(html).toContain('<p role="alert">GitHub has no branch called gone.</p>')
    expect(html).toContain('Back to all changes')
    expect(html).toContain('Nothing to list until the comparison can be measured.')
    expect(html).not.toContain('changed since')
  })

  test('leave out what a person watching may not do', () => {
    expect(strays(false)).toContain('/workspace/notes can move')
    expect(strays(true)).toContain('/workspace/notes stays')
  })
})

describe('OpenFile', () => {
  test('shows what changed in a file that did, and the file otherwise', () => {
    expect(standing(session, 'site/src/form.ts')).toContain('form.ts, M, diff, editable')
    expect(standing(session, 'site/README.md')).toContain('README.md, same, file, editable')
  })

  test('says why a file cannot be edited', () => {
    expect(standing(session, 'site/README.md', true)).toContain('You are watching this session')
    expect(standing(saved, 'site/README.md')).toContain('A saved copy cannot be edited')
  })

  test('draws what it is given while no file is open', () => {
    expect(
      session.page((id) => (
        <Files.Root id={id}>
          <OpenFile.Root empty={<i>Pick one</i>}>never</OpenFile.Root>
        </Files.Root>
      )),
    ).toContain('<i>Pick one</i>')
  })
})

describe('Shuttle.Artifact', () => {
  test('lays a session’s files out as Shuttle does', () => {
    const html = artifact(session)

    expect(html).toContain('All changes in this session')
    expect(html).toContain('No file open')
    expect(artifact(reading)).toContain('Loading the workspace…')
    expect(artifact(empty)).toContain('Nothing here yet')
  })

  test('takes another arrangement of them, on the file it is asked for', () => {
    expect(
      session.page((id) => (
        <Shuttle.Artifact id={id} kind="file" target="site/README.md" files={<Known />} />
      )),
    ).toContain('ready, site/README.md, README.md, 2 changed')
  })
})
