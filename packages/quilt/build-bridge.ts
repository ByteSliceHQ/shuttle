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

await Bun.write(
  join(root, 'dist/bridge.js'),
  'export const bridge = ' + JSON.stringify(script.replace(/<\/script/gi, '<\\/script')) + '\n',
)

await Bun.write(join(root, 'dist/bridge.d.ts'), 'export declare const bridge: string\n')
