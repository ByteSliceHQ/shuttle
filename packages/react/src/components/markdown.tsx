import pierreDark from '@pierre/highlights/themes/pierre-dark'
import pierreLight from '@pierre/highlights/themes/pierre-light'
import { createHighlightsPlugin } from '@pierre/words/highlights'
import { type Components, Markdown as Words } from '@pierre/words/react'
import { memo } from 'react'

import { cn } from '../lib/cn'

/**
 * Hooks get and return each element's whole HTML. Links leave the app, and a table scrolls in a
 * frame of its own so it can still fill the width.
 */
const components: Components = {
  a: (html) => html.replace('<a ', '<a target="_blank" rel="noreferrer" '),
  table: (html) => `<div data-markdown="table-frame">${html}</div>`,
}

const controls = { code: { copy: true, download: false } }

/**
 * Code fences use `@pierre/highlights`, the highlighter `@pierre/diffs` runs on, with the diff
 * viewer's themes: the light or the dark one, by the page's `color-scheme`. An open fence keeps a
 * live tokenizer, so a streamed line re-highlights alone.
 */
const plugins = {
  code: createHighlightsPlugin({
    themes: { light: pierreLight, dark: pierreDark },
    defaultColor: 'light-dark()',
  }),
}

/**
 * Agent output as markdown, with no classes of its own: `@pierre/words` marks each element with
 * `data-markdown`, which `theme.css` or a host's own stylesheet goes by. While `streaming` is
 * true, unfinished syntax is completed as it arrives, new text fades in, and a caret follows it.
 */
export const Prose = memo(function Prose({
  text,
  className,
  streaming = false,
}: {
  text: string
  className?: string
  streaming?: boolean
}) {
  return (
    <Words
      className={className}
      isAnimating={streaming}
      animated={streaming}
      caret={streaming ? 'block' : undefined}
      components={components}
      controls={controls}
      plugins={plugins}
      lineNumbers={false}
    >
      {text}
    </Words>
  )
})

/** Agent output as Shuttle draws it, with the conversation's type scale. */
export const Markdown = memo(function Markdown({
  text,
  className,
  streaming,
}: {
  text: string
  className?: string
  streaming?: boolean
}) {
  return <Prose text={text} streaming={streaming} className={cn('break-words', className)} />
})
