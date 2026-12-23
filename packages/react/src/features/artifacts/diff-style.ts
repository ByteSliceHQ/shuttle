import type { CSSProperties } from 'react'

declare module 'react' {
  interface CSSProperties {
    '--diffs-font-family'?: string
    '--diffs-font-size'?: string
    '--diffs-line-height'?: string
    '--diffs-tab-size'?: string
  }
}

/** How Pierre's Diffs is drawn wherever the app shows code: the file pane and the review tab. */

/** The one drawn goes by the page's `color-scheme`, which `ON_PAGE` has the viewer inherit. */
const THEME = { light: 'github-light-default', dark: 'github-dark-default' } as const

/**
 * The theme sets its own background on the code. This puts the app's surface there instead, so
 * the code sits on the same colour as everything around it. Left to itself the viewer also goes by
 * the computer's setting, which a page that is always light or always dark does not.
 */
const ON_PAGE =
  ':host, pre { --diffs-bg: var(--background) !important; color-scheme: inherit !important; }'

export const FILE_OPTIONS = {
  theme: THEME,
  themeType: 'system',
  disableFileHeader: true,
  overflow: 'scroll',
  unsafeCSS: ON_PAGE,
} as const

/** Diffs draws inside a shadow root, so it is styled through its own variables, not classes. */
export const SURFACE_STYLE: CSSProperties = {
  '--diffs-font-family': 'var(--font-mono)',
  '--diffs-font-size': '12px',
  '--diffs-line-height': '19px',
  '--diffs-tab-size': '2',
}
