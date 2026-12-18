import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

/** Runs the command as a person would, with nothing in the environment to sign in with. */
async function evalCommand(...flags: readonly string[]) {
  const child = Bun.spawn(['bun', join(import.meta.dir, 'main.ts'), ...flags], {
    env: { PATH: Bun.env.PATH },
    stdout: 'pipe',
    stderr: 'pipe',
  })

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])

  return { stdout, stderr, exitCode }
}

describe('the eval command', () => {
  test('prints its plan for the default tasks and starts nothing on a dry run', async () => {
    const ran = await evalCommand('--dry-run', '--repeat', '2')

    expect(ran.exitCode).toBe(0)
    expect(ran.stdout).toContain('teams       conducted, solo')

    expect(ran.stdout).toContain(
      'sessions    28 (no --max-sessions: nothing can start without one)',
    )

    expect(ran.stdout).toContain('fix-failing-test')
    expect(ran.stdout).toContain('mid-session-correction')
    expect(ran.stdout).toEndWith('Dry run: nothing was started.\n')
  })

  test('refuses to start without a ceiling on sessions', async () => {
    const ran = await evalCommand('--url', 'http://localhost:1', '--model', 'cheap/model')

    expect(ran.exitCode).toBe(1)

    expect(ran.stderr).toContain(
      'every session costs real model calls: say how many may start with --max-sessions',
    )
  })

  test('refuses a plan over the ceiling before it signs in or calls the deployment', async () => {
    const ran = await evalCommand('--url', 'http://localhost:1', '--max-sessions', '13')

    expect(ran.exitCode).toBe(1)

    expect(ran.stderr).toContain(
      'the plan starts 14 sessions and --max-sessions allows 13: nothing was started',
    )
  })

  test('proves a task set on this machine, starting nothing', async () => {
    const hard = join(import.meta.dir, 'tasks-hard')
    const some = ['--task', 'corrections-pile-up', '--task', 'investigate-no-edit']
    const ran = await evalCommand('--prove', '--tasks', hard, ...some)

    expect(ran.exitCode).toBe(0)

    expect(ran.stdout).toBe(
      [
        'corrections-pile-up  sound',
        'investigate-no-edit  not proved: it has no solution',
        '',
      ].join('\n'),
    )
  })

  test('refuses a ceiling that is not a count', async () => {
    const ran = await evalCommand('--dry-run', '--max-sessions', 'plenty')

    expect(ran.exitCode).toBe(1)
    expect(ran.stderr).toContain('max-sessions')
  })
})
