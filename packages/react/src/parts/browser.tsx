import { useProjection, useRunStore } from '@swirls/looms/react'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select'
import { TooltipProvider } from '../components/ui/tooltip'
import { BrowserPage, BrowserStart } from '../features/artifacts/browser-page'
import {
  BrowserRoot,
  useBrowser,
  usePlaced,
  useBrowserInside,
  type BrowserRootProps,
} from '../features/artifacts/browser-root'
import { useFreshWorktree } from '../features/artifacts/use-fresh-worktree'
import { worktreeRevision } from '../features/artifacts/worktree-revision'
import { previewSizes } from '../features/preview/preview-frame'
import { MarkingTools, ReviewButton } from '../features/preview/quilt-tools'
import { cn } from '../lib/cn'
import { mergeProps, useRender, type PartProps } from './part'

/**
 * Holds a page of the session's for the parts inside: what is shown, where it has been, how wide
 * it is and what is marked on it. Outside `<Shuttle.Session>` too, with `<Shuttle.Provider>` above.
 */
function BrowserFrame(props: BrowserRootProps) {
  useFreshWorktree(props.id, useProjection(useRunStore(props.id), worktreeRevision))

  return (
    <TooltipProvider>
      <BrowserRoot {...props} />
    </TooltipProvider>
  )
}

/** Goes to the page before. Off where there is none. */
function BrowserBack({ render, ...props }: PartProps<'button'>) {
  const { back } = useBrowser()

  return useRender({
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': 'Back',
        children: 'Back',
        disabled: back === null,
        onClick: () => back?.(),
      },
      props,
    ),
  })
}

/** Goes to the page it went back from. Off where there is none. */
function BrowserForward({ render, ...props }: PartProps<'button'>) {
  const { forward } = useBrowser()

  return useRender({
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': 'Forward',
        children: 'Forward',
        disabled: forward === null,
        onClick: () => forward?.(),
      },
      props,
    ),
  })
}

/** Loads the page again. Marks on it are cleared. */
function BrowserReload({ render, ...props }: PartProps<'button'>) {
  const { reload } = useBrowser()

  return useRender({
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      { type: 'button', 'aria-label': 'Reload', children: 'Reload', onClick: reload },
      props,
    ),
  })
}

/** The address as a form: what is typed is opened on Enter. It holds the field unless given it. */
function BrowserAddress({ render, ...props }: PartProps<'form'>) {
  const { draft, open } = useBrowser()

  return useRender({
    defaultTagName: 'form',
    render,
    props: mergeProps<'form'>(
      {
        children: <BrowserAddressInput />,
        onSubmit: (event) => {
          event.preventDefault()
          open(draft)
        },
      },
      props,
    ),
  })
}

function BrowserAddressInput({ render, ...props }: PartProps<'input'>) {
  const { draft, setDraft, servesPages } = useBrowser()

  return useRender({
    defaultTagName: 'input',
    render,
    props: mergeProps<'input'>(
      {
        value: draft,
        onChange: (event) => setDraft(event.target.value),
        placeholder: servesPages ? 'Port, URL or HTML file' : 'HTML file in the workspace',
        'aria-label': 'Browser address',
      },
      props,
    ),
  })
}

/** What the page is called. Nothing while there is no page. */
function BrowserPageName({ render, ...props }: PartProps<'span'>) {
  const { name } = useBrowser()

  return useRender({
    enabled: name !== '',
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>({ title: name, children: name }, props),
  })
}

/** Widths to try the page at. It holds a button for each of Shuttle's unless given its own. */
function BrowserSizes({ render, ...props }: PartProps<'div'>) {
  return useRender({
    defaultTagName: 'div',
    render,
    props: mergeProps<'div'>(
      {
        role: 'group',
        'aria-label': 'Screen size',
        children: previewSizes.map((size) => <BrowserSize key={size.name} width={size.width} />),
      },
      props,
    ),
  })
}

/** Shows the page at one width, in CSS pixels. 0 fills the space. */
function BrowserSize({
  width,
  render,
  ...props
}: PartProps<'button', { active: boolean }> & { width: number }) {
  const browser = useBrowser()
  const active = browser.width === width
  const name = previewSizes.find((size) => size.width === width)?.name

  return useRender({
    defaultTagName: 'button',
    render,
    state: { active },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': width === 0 ? 'Fit' : `${name ?? 'Width'} (${width}px)`,
        'aria-pressed': active,
        title: width === 0 ? 'Fit' : `${name ?? 'Width'} · ${width}px`,
        children: name ?? `${width}px`,
        onClick: () => browser.resize(width),
      },
      props,
    ),
  })
}

/** A link to the page itself, in a tab of its own. Nothing for a file, or before there is a page. */
function BrowserOpenExternally({ render, ...props }: PartProps<'a'>) {
  const { url } = useBrowser()

  return useRender({
    enabled: url !== '',
    defaultTagName: 'a',
    render,
    props: mergeProps<'a'>(
      {
        href: url,
        target: '_blank',
        rel: 'noreferrer',
        'aria-label': 'Open externally',
        children: 'Open externally',
      },
      props,
    ),
  })
}

/**
 * A choice among the pages the session's agents opened. Nothing until there are two. It is
 * Shuttle's own select: for another, `useBrowser()` has the `pages` and `open`.
 */
function BrowserPages({ className }: { className?: string }) {
  const { pages, target, name, open } = useBrowser()

  if (pages.length < 2) {
    return null
  }

  return (
    <Select value={target} onValueChange={open}>
      <SelectTrigger aria-label="Page" className={cn('max-w-56 font-mono text-[11px]', className)}>
        <SelectValue placeholder={name} />
      </SelectTrigger>
      <SelectContent>
        {pages.map((page) => (
          <SelectItem key={page.target} value={page.target}>
            {page.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** Shows a workspace file's source. Nothing for a page that is served, or without `onSource`. */
function BrowserSource({ render, ...props }: PartProps<'button'>) {
  const { file, openSource } = useBrowserInside()

  return useRender({
    enabled: file !== null && openSource !== undefined,
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': 'Open source',
        title: 'Open source',
        children: 'Open source',
        onClick: () => {
          if (file !== null) {
            openSource?.(file)
          }
        },
      },
      props,
    ),
  })
}

/** Saves a workspace file's HTML as it is shown. Nothing for a page that is served. */
function BrowserDownload({ render, ...props }: PartProps<'a'>) {
  const { file, html } = useBrowser()

  return useRender({
    enabled: html !== null,
    defaultTagName: 'a',
    render,
    props: mergeProps<'a'>(
      {
        'aria-label': 'Download HTML',
        title: 'Download HTML',
        download: file?.split('/').pop(),
        href: 'data:text/html;charset=utf-8,' + encodeURIComponent(html ?? ''),
        children: 'Download HTML',
      },
      props,
    ),
  })
}

/** That a workspace file is the last copy saved, from a sandbox that is not running. */
function BrowserSaved({ render, ...props }: PartProps<'span'>) {
  const { savedCopy } = useBrowser()

  return useRender({
    enabled: savedCopy,
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>({ children: 'Last saved copy' }, props),
  })
}

/**
 * Takes the marking tools out and puts them away. Off until the page is connected, and nothing
 * while there is no page.
 */
function BrowserComment({
  render,
  ...props
}: PartProps<'button', { open: boolean; sent: boolean; connected: boolean }>) {
  const { tools } = useBrowser()
  const connected = tools?.connected === true

  return useRender({
    enabled: tools !== null,
    defaultTagName: 'button',
    render,
    state: { open: tools?.marking === true, sent: tools?.sent === true, connected },
    props: mergeProps<'button'>(
      {
        type: 'button',
        disabled: !connected || tools.busy,
        title: tools?.note ?? undefined,
        'aria-pressed': connected ? tools.marking : undefined,
        children: tools?.sent === true ? 'Added' : 'Comment',
        onClick: () => tools?.toggle(),
      },
      props,
    ),
  })
}

/**
 * The marking tools, for a bar that has them: inspect, comment, draw, a screenshot, undo and
 * clear. Nothing while they are put away. Left out, the page draws them over itself, with
 * `Browser.Review`. They are Shuttle's own buttons: for others, `useBrowser().tools` does the same.
 */
function BrowserTools({ className }: { className?: string }) {
  const { tools } = useBrowser()

  usePlaced('tools')

  if (tools?.marking !== true) {
    return null
  }

  const marking = <MarkingTools control={tools} />

  return className === undefined ? marking : <div className={className}>{marking}</div>
}

/**
 * Shows what would be sent, with how many marks there are: the way to send them. A bar with
 * `Browser.Tools` wants it too. Nothing while the tools are put away.
 */
function BrowserReview() {
  const { tools } = useBrowser()

  return tools?.marking === true ? <ReviewButton control={tools} /> : null
}

/** Why the page can only be looked at. Nothing once it is connected. */
function BrowserNote({ render, ...props }: PartProps<'span'>) {
  const { tools } = useBrowser()
  const note = tools?.note ?? null

  usePlaced('note')

  return useRender({
    enabled: note !== null,
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>({ children: note }, props),
  })
}

/**
 * Whether the session's agents may look at the page, and a way to change it. It is there with the
 * marking tools, and always once it is off, so nobody forgets that they did it.
 */
function BrowserAgentAccess({ render, ...props }: PartProps<'button', { allowed: boolean }>) {
  const { tools, agents } = useBrowser()
  const { allowed } = agents

  const label = allowed
    ? 'Agents can inspect this page. Turn off'
    : 'Agents cannot inspect this page. Turn on'

  return useRender({
    enabled: tools?.connected === true && (tools.marking || !allowed),
    defaultTagName: 'button',
    render,
    state: { allowed },
    props: mergeProps<'button'>(
      {
        type: 'button',
        'aria-label': label,
        'aria-pressed': allowed,
        children: label,
        onClick: () => agents.allow(!allowed),
      },
      props,
    ),
  })
}

/** Says for a moment that an agent has looked at the page. */
function BrowserAgentRead({ render, ...props }: PartProps<'span'>) {
  const { tools, agents } = useBrowser()

  return useRender({
    enabled: tools?.connected === true,
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>(
      { role: 'status', children: agents.read === null ? '' : `An agent read ${agents.read}` },
      props,
    ),
  })
}

/**
 * A page of the session's in parts, in any arrangement, bar or no bar. Only `Browser.Page` is
 * whole: the page, and everything about marking it.
 */
export const Browser = {
  Root: BrowserFrame,
  Back: BrowserBack,
  Forward: BrowserForward,
  Reload: BrowserReload,
  Address: BrowserAddress,
  AddressInput: BrowserAddressInput,
  PageName: BrowserPageName,
  Pages: BrowserPages,
  Sizes: BrowserSizes,
  Size: BrowserSize,
  OpenExternally: BrowserOpenExternally,
  Source: BrowserSource,
  Download: BrowserDownload,
  Saved: BrowserSaved,
  Comment: BrowserComment,
  Tools: BrowserTools,
  Review: BrowserReview,
  Note: BrowserNote,
  AgentAccess: BrowserAgentAccess,
  AgentRead: BrowserAgentRead,
  Page: BrowserPage,
  Start: BrowserStart,
}
