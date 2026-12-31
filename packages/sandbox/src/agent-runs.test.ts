import { describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  BRIDGE_PLAN_ANSWERS_DIR,
  BRIDGE_PLANS_DIR,
  type BridgeAskAnswer,
  type BridgeEvent,
  type BridgePlanAnswer,
} from '../bridge/protocol'
import {
  agentRunState,
  collectAgentFiles,
  liveAgentRuns,
  readAgentEvents,
  readAgentLog,
  removeAgentHome,
  sendAgentInput,
  sendAgentSteer,
  sendAskAnswer,
  sendPlanAnswer,
  sendBrowserAnswer,
  startAgentRun,
  stopAgentRun,
  sweepAgentHomes,
  type AgentRunContainer,
  type AgentRunOptions,
} from './agent-runs'

const bridgeDir = join(import.meta.dir, '../bridge')

/** Runs container commands on this machine, with a throwaway home directory. */
function localContainer(mode: string, { endsGroup = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'shuttle-agent-home-'))
  const root = mkdtempSync(join(tmpdir(), 'shuttle-agent-runs-'))

  const container: AgentRunContainer = {
    exec: async (argv, options) => {
      const child = Bun.spawn(argv, {
        // As Archil runs a command: in a process group of its own, which is killed, whatever is
        // still in it, when the command returns.
        detached: endsGroup,
        env: {
          ...process.env,
          HOME: home,
          SHUTTLE_CODEX_BIN: join(bridgeDir, 'testing/fake-codex.ts'),
          FAKE_CODEX_MODE: mode,
          SHUTTLE_CLAUDE_BIN: join(bridgeDir, 'testing/fake-claude.ts'),
          ...options?.env,
        },
        stdin: options?.stdin ?? 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      })

      const output = async () => {
        const stdout = await new Response(child.stdout).arrayBuffer()
        const stderr = await new Response(child.stderr).arrayBuffer()
        const exitCode = await child.exited

        if (endsGroup) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {
            // Nothing was left in it.
          }
        }

        return { stdout, stderr, exitCode }
      }

      return { output }
    },
  }

  return {
    container,
    home,
    options: { root, bridge: join(bridgeDir, 'main.ts'), runtime: [process.execPath] },
  }
}

const request = { harness: 'codex', prompt: 'Run the tests', cwd: '/tmp' } as const

/** Runs a turn to its end in a home of its own, its conversations kept under `conversations`. */
function startKeeping(container: AgentRunContainer, options: AgentRunOptions, home: string) {
  return async (runKey: string, conversations: string): Promise<string> => {
    await startAgentRun(
      container,
      {
        runKey,
        mode: 'turn',
        request,
        files: { '.codex/auth.json': btoa('mine') },
        ownHome: true,
        conversations,
      },
      options,
    )

    await follow(container, runKey, options)

    return join(home, '.shuttle/homes', runKey)
  }
}

/** Whether process `pid` is running. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}

/** Waits up to `ms` for `check` to hold. */
async function eventually(check: () => boolean | Promise<boolean>, ms = 5000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await check()) {
      return true
    }

    await Bun.sleep(50)
  }

  return check()
}

/** Waits for a run's first event. */
async function firstEvents(
  container: AgentRunContainer,
  runKey: string,
  options: AgentRunOptions,
): Promise<BridgeEvent[]> {
  let events: BridgeEvent[] = []

  await eventually(async () => {
    events = (await readAgentEvents(container, runKey, 0, options)).events

    return events.length > 0
  })

  return events
}

async function follow(
  container: AgentRunContainer,
  runKey: string,
  options: AgentRunOptions,
): Promise<BridgeEvent[]> {
  const events: BridgeEvent[] = []
  let offset = 0

  for (let attempt = 0; attempt < 200; attempt += 1) {
    const page = await readAgentEvents(container, runKey, offset, options)

    events.push(...page.events)
    offset = page.offset

    if (page.done) {
      return events
    }

    await Bun.sleep(50)
  }

  throw new Error(`run ${runKey} did not finish; got ${JSON.stringify(events)}`)
}

describe('browser answers', () => {
  test('keep the first answer and refuse runs that are gone', async () => {
    const { container, options } = localContainer('turn')
    const id = crypto.randomUUID()

    expect(await sendBrowserAnswer(container, 'gone', id, '{}', options)).toEqual({
      delivered: false,
    })

    mkdirSync(join(options.root ?? '', 'live'))

    expect(await sendBrowserAnswer(container, 'live', id, '{"text":"first"}', options)).toEqual({
      delivered: true,
    })

    expect(await sendBrowserAnswer(container, 'live', id, '{"text":"second"}', options)).toEqual({
      delivered: false,
    })

    const folder = join(options.root ?? '', 'live', 'browser')

    expect(readFileSync(join(folder, `${id}.answer.json`), 'utf8')).toBe('{"text":"first"}')
    expect(readdirSync(folder)).toEqual([`${id}.answer.json`])

    const refusal = async (runKey: string, requestId: string) => {
      try {
        await sendBrowserAnswer(container, runKey, requestId, '{}', options)
        return 'sent'
      } catch (error) {
        return error instanceof Error ? error.message : 'not an error'
      }
    }

    expect(await refusal('live', '../x')).toBe('invalid browser request id')
    expect(await refusal('../live', id)).toBe('invalid agent run key')
  })

  test("leaves a person's message for a working run, once", async () => {
    const { container, options } = localContainer('turn')
    const steer = { messageId: 'msg_1', text: 'Use bun' }

    expect(await sendAgentSteer(container, 'gone', steer, options)).toEqual({ written: false })

    mkdirSync(join(options.root ?? '', 'live'))

    expect(await sendAgentSteer(container, 'live', steer, options)).toEqual({ written: true })

    expect(
      await sendAgentSteer(container, 'live', { ...steer, text: 'Sent twice' }, options),
    ).toEqual({ written: false })

    const folder = join(options.root ?? '', 'live', 'steer')

    expect(JSON.parse(readFileSync(join(folder, 'msg_1.steer.json'), 'utf8'))).toEqual(steer)
    expect(readdirSync(folder)).toEqual(['msg_1.steer.json'])

    // Once the bridge has taken it, the same message is not left again either.
    renameSync(join(folder, 'msg_1.steer.json'), join(folder, 'msg_1.steer.json.taken'))
    expect(await sendAgentSteer(container, 'live', steer, options)).toEqual({ written: false })

    let refused = 'sent'

    try {
      await sendAgentSteer(container, 'live', { messageId: '../x', text: '' }, options)
    } catch (error) {
      refused = error instanceof Error ? error.message : 'not an error'
    }

    expect(refused).toBe('invalid message id')
  })

  test('hands a run the first answer to its questions, and only that', async () => {
    const { container, options } = localContainer('turn')
    const id = crypto.randomUUID()

    expect(await sendAskAnswer(container, 'gone', id, { kind: 'deferred' }, options)).toEqual({
      delivered: false,
    })

    mkdirSync(join(options.root ?? '', 'live'))

    const first: BridgeAskAnswer = {
      kind: 'answered',
      answers: [{ question: 'Which?', selected: ['Redis'] }],
    }

    expect(await sendAskAnswer(container, 'live', id, first, options)).toEqual({ delivered: true })

    expect(await sendAskAnswer(container, 'live', id, { kind: 'deferred' }, options)).toEqual({
      delivered: false,
    })

    expect(
      JSON.parse(
        readFileSync(join(options.root ?? '', 'live', 'ask', `${id}.answer.json`), 'utf8'),
      ),
    ).toEqual(first)
  })

  test('hands a run what the session made of a plan, apart from the plans it wrote', async () => {
    const { container, options } = localContainer('turn')
    const id = crypto.randomUUID()

    const recorded: BridgePlanAnswer = {
      kind: 'recorded',
      items: [{ id: 'design', title: 'Agree the design', status: 'pending' }],
    }

    expect(await sendPlanAnswer(container, 'gone', id, recorded, options)).toEqual({
      delivered: false,
    })

    mkdirSync(join(options.root ?? '', 'live'))

    expect(await sendPlanAnswer(container, 'live', id, recorded, options)).toEqual({
      delivered: true,
    })

    // Not among the agent's plans, where the bridge would take it for one.
    expect(
      JSON.parse(
        readFileSync(
          join(options.root ?? '', 'live', BRIDGE_PLAN_ANSWERS_DIR, `${id}.answer.json`),
          'utf8',
        ),
      ),
    ).toEqual(recorded)

    expect(existsSync(join(options.root ?? '', 'live', BRIDGE_PLANS_DIR))).toBe(false)

    expect(sendPlanAnswer(container, 'live', '../x', recorded, options)).rejects.toThrow(
      'invalid plan id',
    )
  })
})

/** Every file in `dir` that holds `text`. */
function holding(dir: string, text: string): string[] {
  return readdirSync(dir).filter((name) => readFileSync(join(dir, name), 'utf8').includes(text))
}

describe('sign-in codes', () => {
  const login = { mode: 'login', request: { harness: 'claude-code' } } as const

  test('are used once and left nowhere in the run directory', async () => {
    const { container, options } = localContainer('happy')
    const dir = join(options.root, 'login_1')

    await startAgentRun(container, { runKey: 'login_1', ...login }, options)
    await firstEvents(container, 'login_1', options)
    await sendAgentInput(container, 'login_1', 'good-code', options)

    const events = await follow(container, 'login_1', options)

    expect(events.at(-1)).toMatchObject({ type: 'login_done', success: true })
    expect(holding(dir, 'good-code')).toEqual([])
    expect(existsSync(join(dir, 'input'))).toBe(false)
  })

  test('sent after the sign-in ended are not kept', async () => {
    const { container, options } = localContainer('happy')
    const dir = join(options.root, 'login_1')

    await startAgentRun(container, { runKey: 'login_1', ...login }, options)
    await firstEvents(container, 'login_1', options)
    await stopAgentRun(container, 'login_1', options)

    expect(
      await eventually(
        async () => (await agentRunState(container, 'login_1', options)) === 'exited',
      ),
    ).toBe(true)

    await sendAgentInput(container, 'login_1', 'late-code', options)

    expect(holding(dir, 'late-code')).toEqual([])
    expect(existsSync(join(dir, 'input'))).toBe(false)
  })
})

describe('agent runs', () => {
  test('runs a detached turn and reads its events by offset', async () => {
    const { container, options } = localContainer('turn')

    expect(await agentRunState(container, 'turn_1', options)).toBe('missing')

    expect(
      await startAgentRun(container, { runKey: 'turn_1', mode: 'turn', request }, options),
    ).toEqual({ started: true })

    const events = await follow(container, 'turn_1', options)

    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index + 1))
    expect(events[0]).toMatchObject({ type: 'thread', vendorThreadId: 'thr_new' })

    expect(events.at(-1)).toMatchObject({
      type: 'turn_done',
      status: 'completed',
      text: 'All done.',
    })

    // A reader that restarts from an earlier offset gets the same tail again.
    const middle = await readAgentEvents(container, 'turn_1', 0, options)
    const again = await readAgentEvents(container, 'turn_1', middle.offset, options)

    expect(middle.events).toEqual(events)
    expect(again).toEqual({ events: [], offset: middle.offset, done: false })
  })

  test('tells which agents are working, and throws when it cannot', async () => {
    const { container, options } = localContainer('hang')

    expect(await liveAgentRuns(container, options)).toEqual([])

    await startAgentRun(container, { runKey: 'turn_1', mode: 'turn', request }, options)

    expect(await liveAgentRuns(container, options)).toEqual(['turn_1'])

    await stopAgentRun(container, 'turn_1', options)

    expect(
      await eventually(async () => (await liveAgentRuns(container, options)).length === 0),
    ).toBe(true)

    const broken: AgentRunContainer = {
      exec: async () => ({
        output: async () => ({
          stdout: new ArrayBuffer(0),
          stderr: new ArrayBuffer(0),
          exitCode: 1,
        }),
      }),
    }

    expect(liveAgentRuns(broken, options)).rejects.toThrow('which agents are working')
  })

  test('starting the same run twice does not run the agent twice', async () => {
    const { container, options } = localContainer('turn')
    const input = { runKey: 'turn_once', mode: 'turn', request } as const

    expect(await startAgentRun(container, input, options)).toEqual({ started: true })
    expect(await startAgentRun(container, input, options)).toEqual({ started: false })

    const events = await follow(container, 'turn_once', options)

    expect(events.filter((event) => event.type === 'turn_done')).toHaveLength(1)
  })

  test('stopping a run interrupts it and still ends the event file', async () => {
    const { container, options } = localContainer('hang')

    await startAgentRun(container, { runKey: 'turn_hang', mode: 'turn', request }, options)

    for (let attempt = 0; attempt < 100; attempt += 1) {
      const page = await readAgentEvents(container, 'turn_hang', 0, options)

      if (page.events.length > 0) {
        break
      }

      await Bun.sleep(50)
    }

    expect(await agentRunState(container, 'turn_hang', options)).toBe('running')

    await stopAgentRun(container, 'turn_hang', options)

    const events = await follow(container, 'turn_hang', options)

    expect(events.at(-1)).toMatchObject({ type: 'turn_done', status: 'interrupted' })

    for (let attempt = 0; attempt < 100; attempt += 1) {
      if ((await agentRunState(container, 'turn_hang', options)) === 'exited') {
        break
      }

      await Bun.sleep(50)
    }

    expect(await agentRunState(container, 'turn_hang', options)).toBe('exited')
  })

  test('places sign-in files before the run and reads them back after', async () => {
    const { container, options, home } = localContainer('turn')
    const auth = btoa('{"token":"abc"}')

    await startAgentRun(
      container,
      { runKey: 'turn_files', mode: 'turn', request, files: { '.codex/auth.json': auth } },
      options,
    )

    expect(readFileSync(join(home, '.codex/auth.json'), 'utf8')).toBe('{"token":"abc"}')

    expect(
      await collectAgentFiles(container, ['.codex/auth.json', '.codex/none.json'], options),
    ).toEqual({ '.codex/auth.json': auth })

    await follow(container, 'turn_files', options)
  })

  test('gives each run that asks a home of its own, and removes it', async () => {
    const { container, options, home } = localContainer('turn')
    const envFile = join(home, 'seen.json')
    const alice = btoa('alice')
    const bob = btoa('bob')

    // The sandbox points Codex at a directory in its home, which the run's own home follows.
    const withCodexHome: AgentRunContainer = {
      exec: (argv, execOptions) =>
        container.exec(argv, {
          ...execOptions,
          env: {
            CODEX_HOME: join(home, '.codex'),
            FAKE_CODEX_ENV_FILE: envFile,
            ...execOptions?.env,
          },
        }),
    }

    const start = (runKey: string, auth: string) =>
      startAgentRun(
        withCodexHome,
        { runKey, mode: 'turn', request, files: { '.codex/auth.json': auth }, ownHome: true },
        options,
      )

    await start('turn_alice', alice)
    await follow(container, 'turn_alice', options)

    const aliceHome = join(home, '.shuttle/homes/turn_alice')

    expect(JSON.parse(readFileSync(envFile, 'utf8'))).toEqual({
      HOME: aliceHome,
      CODEX_HOME: join(aliceHome, '.codex'),
    })

    await start('turn_bob', bob)

    // Neither run's sign-in is in the sandbox's home or the other's.
    expect(existsSync(join(home, '.codex/auth.json'))).toBe(false)

    const paths = ['.codex/auth.json']

    expect(
      await collectAgentFiles(container, paths, { ...options, ownHomeOf: 'turn_alice' }),
    ).toEqual({ '.codex/auth.json': alice })

    expect(
      await collectAgentFiles(container, paths, { ...options, ownHomeOf: 'turn_bob' }),
    ).toEqual({
      '.codex/auth.json': bob,
    })

    expect(await collectAgentFiles(container, paths, options)).toEqual({})

    await removeAgentHome(container, 'turn_alice')

    expect(existsSync(aliceHome)).toBe(false)
    expect(existsSync(join(home, '.shuttle/homes/turn_bob/.codex/auth.json'))).toBe(true)

    await follow(container, 'turn_bob', options)
  })

  test('sweeps the homes of runs that have stopped and gone quiet, and only those', async () => {
    const { container, options, home } = localContainer('turn')
    const { container: hanging } = localContainer('hang')
    const homes = join(home, '.shuttle/homes')
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000)

    const own = (runKey: string, via = container) =>
      startAgentRun(
        via,
        { runKey, mode: 'turn', request, files: { '.codex/auth.json': 'eA==' }, ownHome: true },
        options,
      )

    const backdate = (path: string) => {
      for (const name of readdirSync(path)) {
        utimesSync(join(path, name), hourAgo, hourAgo)
      }

      utimesSync(path, hourAgo, hourAgo)
    }

    // Ended an hour ago: its home goes.
    await own('turn_old')
    await follow(container, 'turn_old', options)
    backdate(join(options.root, 'turn_old'))

    // Ended just now: kept, for a turn whose reading failed to come back to.
    await own('turn_new')
    await follow(container, 'turn_new', options)

    // Still working, however long ago it started.
    await own('turn_live', {
      exec: (argv, o) => hanging.exec(argv, { ...o, env: { ...o?.env, HOME: home } }),
    })

    backdate(join(options.root, 'turn_live'))

    // Never started, an hour ago: its home goes.
    mkdirSync(join(homes, 'turn_lost'), { recursive: true })
    backdate(join(homes, 'turn_lost'))

    await sweepAgentHomes(container, options)

    expect(readdirSync(homes).toSorted()).toEqual(['turn_live', 'turn_new'])

    await stopAgentRun(container, 'turn_live', options)
  })

  test('a pid from before the machine restarted is not the run, however alive it is', async () => {
    const { container, options, home } = localContainer('turn')
    const dir = join(options.root, 'turn_reused')

    // The disk outlived the machine: the recorded pid now belongs to another process (this one).
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'request.json'), '{}')
    writeFileSync(join(dir, 'pid'), String(process.pid))
    writeFileSync(join(dir, 'boot'), 'a boot long gone')

    expect(await agentRunState(container, 'turn_reused', options)).toBe('exited')

    // Stopping it leaves that other process alone.
    await stopAgentRun(container, 'turn_reused', options)

    // And its home, once quiet, is swept.
    mkdirSync(join(home, '.shuttle/homes/turn_reused'), { recursive: true })

    const hourAgo = new Date(Date.now() - 60 * 60 * 1000)

    for (const name of readdirSync(dir)) {
      utimesSync(join(dir, name), hourAgo, hourAgo)
    }

    utimesSync(dir, hourAgo, hourAgo)
    await sweepAgentHomes(container, options)

    expect(existsSync(join(home, '.shuttle/homes/turn_reused'))).toBe(false)
  })

  test('never sweeps through a link where the homes should be', async () => {
    const { container, options, home } = localContainer('turn')
    const elsewhere = mkdtempSync(join(tmpdir(), 'shuttle-not-homes-'))
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000)

    mkdirSync(join(elsewhere, 'precious'))
    utimesSync(join(elsewhere, 'precious'), hourAgo, hourAgo)
    mkdirSync(join(home, '.shuttle'), { recursive: true })
    symlinkSync(elsewhere, join(home, '.shuttle/homes'))

    await sweepAgentHomes(container, options)

    expect(existsSync(join(elsewhere, 'precious'))).toBe(true)
  })

  test('reads back sign-in files larger than a pipe buffer', async () => {
    const { container, options, home } = localContainer('turn')
    const big = 'x'.repeat(400_000)

    writeFileSync(join(home, 'big.json'), big)

    const files = await collectAgentFiles(container, ['big.json'], options)

    expect(atob(files['big.json'] ?? '')).toBe(big)
  })

  test('keeps the request and secrets out of the launch command line', async () => {
    const { container, options } = localContainer('turn')
    const seen: string[][] = []

    const spy: AgentRunContainer = {
      exec: (argv, execOptions) => {
        seen.push(argv)
        return container.exec(argv, execOptions)
      },
    }

    await startAgentRun(
      spy,
      {
        runKey: 'turn_secret',
        mode: 'turn',
        request: { ...request, prompt: 'prompt-marker' },
        env: { OPENAI_API_KEY: 'key-marker' },
        files: { '.codex/auth.json': btoa('file-marker') },
      },
      options,
    )

    const commandLines = JSON.stringify(seen)

    expect(commandLines).not.toContain('prompt-marker')
    expect(commandLines).not.toContain('key-marker')
    expect(commandLines).not.toContain(btoa('file-marker'))

    await follow(container, 'turn_secret', options)
  })

  test('rejects a run key that could escape the runs directory', async () => {
    const { container, options } = localContainer('turn')

    expect(readAgentEvents(container, '../etc', 0, options)).rejects.toThrow(
      'invalid agent run key',
    )

    expect(existsSync(join(options.root ?? '', '..', 'etc', 'request.json'))).toBe(false)
  })

  test('a bridge that dies on the way up is seen as gone, with the reason in its log', async () => {
    const { container, options } = localContainer('ok')
    const broken = { ...options, bridge: '/nowhere/shuttle-bridge/main.ts' }

    await startAgentRun(container, { runKey: 'turn_dead', mode: 'turn', request }, broken)

    // It never writes its own pid, which used to read as "still starting" for ever.
    let state = await agentRunState(container, 'turn_dead', broken)

    for (let i = 0; i < 50 && state !== 'exited'; i++) {
      await Bun.sleep(20)
      state = await agentRunState(container, 'turn_dead', broken)
    }

    expect(state).toBe('exited')
    expect(await readAgentLog(container, 'turn_dead', broken)).toContain('shuttle-bridge')
    expect((await readAgentEvents(container, 'turn_dead', 0, broken)).events).toEqual([])
  })

  test('the bridge outlives a sandbox that ends the process group of the command that started it', async () => {
    const { container, options } = localContainer('hang', { endsGroup: true })

    await startAgentRun(container, { runKey: 'turn_group', mode: 'turn', request }, options)

    // Before, the bridge was in that group and died before it wrote anything.
    expect((await firstEvents(container, 'turn_group', options)).length).toBeGreaterThan(0)
    expect(await agentRunState(container, 'turn_group', options)).toBe('running')

    await stopAgentRun(container, 'turn_group', options)

    const events = await follow(container, 'turn_group', options)

    expect(events.at(-1)).toMatchObject({ type: 'turn_done', status: 'interrupted' })
  })

  test('stopping a run kills what the bridge started that would not stop', async () => {
    const { container, options } = localContainer('stubborn', { endsGroup: true })
    const pidFile = join(options.root, 'fake-codex.pid')

    await startAgentRun(
      container,
      { runKey: 'turn_stubborn', mode: 'turn', request, env: { FAKE_CODEX_PID_FILE: pidFile } },
      options,
    )

    await firstEvents(container, 'turn_stubborn', options)

    const vendor = Number(readFileSync(pidFile, 'utf8'))
    const bridge = Number(readFileSync(join(options.root, 'turn_stubborn/pid'), 'utf8'))

    expect(running(vendor)).toBe(true)

    // The bridge leads its own group, and the vendor's command line is in it.
    expect(readFileSync(join(options.root, 'turn_stubborn/group'), 'utf8').trim()).toBe(
      String(bridge),
    )

    await stopAgentRun(container, 'turn_stubborn', { ...options, graceSeconds: 1 })

    expect(await eventually(() => !running(vendor) && !running(bridge))).toBe(true)
    expect(await agentRunState(container, 'turn_stubborn', options)).toBe('exited')
  })

  test.if(existsSync('/proc/self/stat'))(
    'a pid taken by another process after a container restart is not the run',
    async () => {
      const { container, options } = localContainer('hang')

      await startAgentRun(container, { runKey: 'turn_restart', mode: 'turn', request }, options)
      await firstEvents(container, 'turn_restart', options)

      const dir = join(options.root, 'turn_restart')

      const [pid = '', started = ''] = readFileSync(join(dir, 'launch.start'), 'utf8')
        .trim()
        .split(' ')

      expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe(pid)
      expect(Number(started)).toBeGreaterThan(0)
      expect(await agentRunState(container, 'turn_restart', options)).toBe('running')

      // The container restarted and the same pid went to another process: the host's boot id
      // is the same, the start time is not. The record is read with or without a final newline.
      for (const end of ['', '\n']) {
        writeFileSync(join(dir, 'launch.start'), `${pid} ${Number(started) - 1}${end}`)

        expect(await agentRunState(container, 'turn_restart', options)).toBe('exited')
      }

      writeFileSync(join(dir, 'launch.start'), `${pid} ${started}`)
      await stopAgentRun(container, 'turn_restart', options)
      await follow(container, 'turn_restart', options)
    },
  )

  test('a pid file naming no process of its own (0, -1, 1) is not the run, and is not signalled', async () => {
    const { container, options } = localContainer('turn')

    for (const pid of ['0', '-1', '1', 'nonsense']) {
      const dir = join(options.root, 'turn_bogus')

      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'request.json'), '{}')
      writeFileSync(join(dir, 'pid'), pid)
      writeFileSync(join(dir, 'group'), pid)

      expect(await agentRunState(container, 'turn_bogus', options)).toBe('exited')

      // `kill -TERM 0` would reach this test's own process group.
      await stopAgentRun(container, 'turn_bogus', { ...options, graceSeconds: 0 })
    }

    expect(running(process.pid)).toBe(true)
  })

  test("a run with its own home gets the vendors' config directories it names, owner only", async () => {
    const { container, options, home } = localContainer('turn')

    await startAgentRun(
      container,
      {
        runKey: 'turn_dirs',
        mode: 'turn',
        request,
        ownHome: true,
        env: { CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude') },
      },
      options,
    )

    await follow(container, 'turn_dirs', options)

    for (const name of ['.codex', '.claude']) {
      const made = join(home, '.shuttle/homes/turn_dirs', name)

      expect(statSync(made).isDirectory()).toBe(true)
      expect(statSync(made).mode & 0o777).toBe(0o700)
    }
  })

  test('a run with its own home finds the conversations of the runs before it', async () => {
    const { container, options, home } = localContainer('turn')
    const start = startKeeping(container, options, home)
    const first = await start('turn_one', 'alice')

    writeFileSync(join(first, '.codex/sessions/rollout-1.jsonl'), 'asked')
    writeFileSync(join(first, '.claude/projects/chat.jsonl'), 'asked')
    await removeAgentHome(container, 'turn_one')
    expect(existsSync(first)).toBe(false)

    const second = await start('turn_two', 'alice')

    expect(readFileSync(join(second, '.codex/sessions/rollout-1.jsonl'), 'utf8')).toBe('asked')
    expect(readFileSync(join(second, '.claude/projects/chat.jsonl'), 'utf8')).toBe('asked')

    // The sign-in went with the first run's home, and is not among what is kept.
    await removeAgentHome(container, 'turn_two')
    expect(readdirSync(join(home, '.shuttle/conversations/alice/.codex'))).toEqual(['sessions'])

    // Another person, or another session, has none of it.
    const other = await start('turn_three', 'bob')

    expect(readdirSync(join(other, '.codex/sessions'))).toEqual([])
    expect(readdirSync(join(other, '.claude/projects'))).toEqual([])
  })

  test('a run whose conversations cannot be kept goes on without them', async () => {
    const { container, options, home } = localContainer('turn')

    mkdirSync(join(home, '.shuttle'))
    writeFileSync(join(home, '.shuttle/conversations'), 'in the way')

    const own = await startKeeping(container, options, home)('turn_one', 'alice')

    expect(existsSync(join(own, '.codex/auth.json'))).toBe(true)
  })

  test('sweeps conversations nobody has gone on with for a month, and only those', async () => {
    const { container, options, home } = localContainer('turn')
    const kept = join(home, '.shuttle/conversations')
    const old = new Date(Date.now() - 40 * 24 * 60 * 60_000)

    for (const name of ['old', 'used-again', 'new']) {
      mkdirSync(join(kept, name, '.codex/sessions'), { recursive: true })
    }

    utimesSync(join(kept, 'old'), old, old)
    utimesSync(join(kept, 'used-again'), old, old)
    await startKeeping(container, options, home)('turn_one', 'used-again')
    await sweepAgentHomes(container, options)
    expect(readdirSync(kept).toSorted()).toEqual(['new', 'used-again'])
  })

  test('a config directory the environment names is made before the agent starts', async () => {
    const { container, options, home } = localContainer('turn')
    const codexHome = join(home, 'pinned/.codex')

    await startAgentRun(
      container,
      { runKey: 'turn_pinned', mode: 'turn', request, env: { CODEX_HOME: codexHome } },
      options,
    )

    await follow(container, 'turn_pinned', options)

    expect(statSync(codexHome).mode & 0o777).toBe(0o700)
  })
})
