import type { SandboxHost } from './host'

/**
 * The agent bridge as one self-contained file per entrypoint, keyed by its path under the bridge
 * directory, with a digest that changes whenever any of them does. `agent-bridge.gen.ts` holds
 * the one this package was built with.
 */
export interface AgentBridge {
  readonly digest: string
  readonly files: Readonly<Record<string, string>>
}

/** Where the agent bridge lives in every sandbox. */
export const AGENT_BRIDGE_DIR = '/opt/shuttle-bridge'

/** Holds the digest of the bridge last written into the directory, beside it. */
const DIGEST_FILE = '.shuttle-bridge-digest'

/** What to put where: the bridge, and the directory it goes in. */
export interface AgentBridgeInstall {
  readonly bridge: AgentBridge
  readonly dir: string
}

/**
 * Puts `install.bridge` in the sandbox unless the digest beside it says it is already there. A
 * sandbox that outlives a release (a person's own, or one stopped and started again) still has the
 * bridge of the image it was made from; without this its agents never get a newer bridge's tools.
 *
 * Each file is written beside its place and renamed over it, so a bridge starting meanwhile reads
 * a whole file, old or new. The digest is written last: a sync cut short is done again. Files the
 * image put there that the bundle does not replace are left alone; nothing launches them.
 */
export async function syncAgentBridge(
  host: SandboxHost,
  install: AgentBridgeInstall,
): Promise<'current' | 'written'> {
  const { bridge, dir } = install
  const digestPath = `${dir}/${DIGEST_FILE}`

  const present = await host.readFile(digestPath).then(
    (text) => text.trim(),
    () => '',
  )

  if (present === bridge.digest) {
    return 'current'
  }

  const paths = Object.keys(bridge.files).map((name) => `${dir}/${name}`)

  for (const folder of new Set(paths.map((path) => path.slice(0, path.lastIndexOf('/'))))) {
    await host.mkdir(folder)
  }

  for (const [name, text] of Object.entries(bridge.files)) {
    await host.writeFile(`${dir}/${name}.next`, text)
  }

  const renamed = await (
    await host.exec([
      'sh',
      '-c',
      'set -e; digest="$1"; file="$2"; shift 2; for path; do mv -f -- "$path.next" "$path"; done; printf %s "$digest" > "$file"',
      'sh',
      bridge.digest,
      digestPath,
      ...paths,
    ])
  ).output()

  if (renamed.exitCode !== 0) {
    throw new Error(
      `could not put the agent bridge in ${dir}: ${new TextDecoder().decode(renamed.stderr).trim()}`,
    )
  }

  return 'written'
}
