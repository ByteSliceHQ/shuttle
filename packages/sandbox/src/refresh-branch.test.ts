import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { $ } from 'bun'

import { refreshBranchScript } from './workspace-summary'

const git = ['git', '-c', 'user.name=Test', '-c', 'user.email=test@local']

test('a shallow session is given what landed on the default branch, and can merge it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shuttle-refresh-'))
  const remote = join(root, 'origin')
  const work = join(root, 'work')

  const land = async (name: string) => {
    writeFileSync(join(remote, name), name)
    await $`${git} -C ${remote} add -A`.quiet()
    await $`${git} -C ${remote} commit -q -m ${name}`.quiet()

    return (await $`git -C ${remote} rev-parse HEAD`.text()).trim()
  }

  await $`git init -q -b main ${remote}`.quiet()
  await land('first')
  await land('second')
  await $`git clone -q --depth 1 file://${remote} ${work}`.quiet()
  await $`git -C ${work} checkout -q -b session`.quiet()
  writeFileSync(join(work, 'mine'), 'uncommitted')

  await land('third')
  const latest = await land('fourth')

  const refresh = () => $`bash -c ${refreshBranchScript('main')}`.cwd(work).quiet().nothrow()

  // The first time and again: a branch the sandbox already has is fetched anew.
  expect((await refresh()).stdout.toString().trim()).toBe(latest)
  const newest = await land('fifth')
  expect((await refresh()).stdout.toString().trim()).toBe(newest)

  // The session's own branch and files are where they were until the agent merges.
  expect(await Bun.file(join(work, 'fifth')).exists()).toBe(false)
  await $`${git} -C ${work} merge -q origin/main`.quiet()
  expect(await Bun.file(join(work, 'fifth')).text()).toBe('fifth')
  expect(await Bun.file(join(work, 'mine')).text()).toBe('uncommitted')

  // A branch the origin does not have is a failure, not a silent success.
  const missing = await $`bash -c ${refreshBranchScript('nowhere')}`.cwd(work).quiet().nothrow()

  expect(missing.exitCode).not.toBe(0)
})
