import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Starts the site as a person would, on a free port with a database of its own. */
export async function startSite() {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port
  await probe.stop(true)

  const server = Bun.spawn(['bun', 'run', 'start'], {
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE: join(mkdtempSync(join(tmpdir(), 'fairwater-')), 'site.sqlite'),
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })

  const url = `http://127.0.0.1:${port}`

  for (let tries = 0; tries < 100; tries += 1) {
    const up = await fetch(url).then(
      () => true,
      () => false,
    )

    if (up) {
      return { url, stop: () => server.kill() }
    }

    await Bun.sleep(100)
  }

  server.kill()
  throw new Error('the site did not start')
}

export const booking = (change: Record<string, unknown> = {}) => ({
  boat: 'single',
  date: '2031-06-14',
  startHour: 10,
  hours: 2,
  quantity: 2,
  name: 'Ada Marsh',
  email: 'ada@example.com',
  ...change,
})
