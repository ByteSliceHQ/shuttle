import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import type { DaytonaSandboxLike } from '../daytona-host'

/**
 * Stands in for a Daytona sandbox on this machine. Like Daytona, it runs a command through a
 * shell and hands back only what the command printed to stdout, as one string.
 */
export function localDaytona() {
  const commands: string[] = []

  const sandbox: DaytonaSandboxLike = {
    process: {
      async executeCommand(command, cwd, env) {
        commands.push(command)

        const child = Bun.spawn(['sh', '-c', command], {
          cwd,
          env: { ...process.env, ...env },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'ignore',
        })

        return { result: await new Response(child.stdout).text(), exitCode: await child.exited }
      },
    },
    fs: {
      async uploadFile(file, remotePath) {
        mkdirSync(dirname(remotePath), { recursive: true })
        writeFileSync(remotePath, file)
      },
      async downloadFile(remotePath) {
        return readFileSync(remotePath)
      },
    },
  }

  return { sandbox, commands }
}
