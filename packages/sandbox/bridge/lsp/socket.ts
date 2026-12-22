import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

/** Where the daemon listens and `shuttle-lsp` finds it. */
export function socketPath(): string {
  return process.env.SHUTTLE_LSP_SOCKET ?? join(tmpdir(), `shuttle-lsp-${userInfo().uid}.sock`)
}
