import { readFileSync } from 'node:fs'

import { parseJson } from '../json.ts'
import {
  decodePreviewBrowserCliRequest,
  PREVIEW_BROWSER_REQUEST_ENV,
  type PreviewBrowserResult,
} from './protocol.ts'
import { runPreviewBrowser } from './runner.ts'

/**
 * shuttle-browser: executes one unattended preview browser action inside the sandbox.
 *
 * Reads a `PreviewBrowserCliRequest` JSON payload from `SHUTTLE_BROWSER_REQUEST` (used by
 * `sandbox.exec`, avoiding shell escaping) or stdin, runs `runPreviewBrowser`, and prints one
 * `PreviewBrowserResult` JSON line on stdout.
 */
function readRequestText(): string {
  const fromEnv = process.env[PREVIEW_BROWSER_REQUEST_ENV]

  if (fromEnv !== undefined && fromEnv !== '') {
    return fromEnv
  }

  return readFileSync(0, 'utf8')
}

function writeReply(result: PreviewBrowserResult): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    process.stdout.write(`${JSON.stringify(result)}\n`, (error) =>
      error ? reject(error) : resolve(),
    )
  })
}

async function main(): Promise<void> {
  const raw = readRequestText().trim()
  const request = decodePreviewBrowserCliRequest(raw === '' ? undefined : parseJson(raw))

  if (request === undefined) {
    await writeReply({ ok: false, error: 'Invalid preview browser request.' })
    return
  }

  const controller = new AbortController()
  const stop = () => controller.abort()

  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)

  try {
    const result = await runPreviewBrowser(request, { signal: controller.signal })

    await writeReply(result)
  } catch (cause) {
    await writeReply({
      ok: false,
      action: request.input.action,
      error: cause instanceof Error ? cause.message : String(cause),
    })
  }
}

if (import.meta.main) {
  await main()
  process.exit(process.exitCode ?? 0)
}
