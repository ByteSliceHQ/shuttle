import { join } from 'node:path'

const root = import.meta.dirname

const result = await Bun.build({
  entrypoints: [join(root, 'src/frame.ts')],
  target: 'browser',
  format: 'iife',
  minify: true,
})

const output = result.outputs[0]

if (!result.success || output === undefined) {
  throw new AggregateError(result.logs, 'Could not build Quilt')
}

const license = await Bun.file(join(root, 'node_modules/html-to-image/LICENSE')).text()
const script = '/* ' + license + ' */\n' + (await output.text())

// ASCII only, as escapes, so the page reads it right whatever charset a host serves it with.
const source = script
  .replace(/<\/script/gi, '<\\/script')
  .replace(/[\u0080-\uffff]/g, (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))

// Names this build, so a host can serve it under a path that is cached for good.
const hash = new Bun.CryptoHasher('sha256').update(source).digest('hex').slice(0, 16)

await Bun.write(
  join(root, 'dist/bridge.js'),
  'export const bridge = ' +
    JSON.stringify(source) +
    '\nexport const bridgeHash = ' +
    JSON.stringify(hash) +
    '\n',
)

await Bun.write(
  join(root, 'dist/bridge.d.ts'),
  'export declare const bridge: string\n/** Changes whenever `bridge` does. */\nexport declare const bridgeHash: string\n',
)
