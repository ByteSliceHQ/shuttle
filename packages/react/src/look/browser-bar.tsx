import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  CodeXml,
  Download,
  ExternalLink,
  MessageSquarePlus,
  RotateCw,
} from 'lucide-react'
import type { ReactNode } from 'react'

import { Browser, previewSizes, useBrowser } from '../public'
import { Button, buttonVariants, Input, Tooltip, TooltipContent, TooltipTrigger } from '../ui'

const iconLink = buttonVariants({ variant: 'ghost', size: 'icon-sm' })

function Reload() {
  return (
    <Browser.Reload render={<Button variant="ghost" size="icon-sm" />}>
      <RotateCw />
    </Browser.Reload>
  )
}

/** How wide the page is, and the way to see it in a tab of its own. */
function View() {
  const { width } = useBrowser()

  return (
    <>
      <Browser.Sizes className="flex items-center">
        {previewSizes.map((size) => (
          <Browser.Size
            key={size.name}
            width={size.width}
            render={
              <Button size="icon-sm" variant={width === size.width ? 'secondary' : 'ghost'} />
            }
          >
            <size.icon />
          </Browser.Size>
        ))}
      </Browser.Sizes>
      <Browser.OpenExternally data-slot="button" className={iconLink}>
        <ExternalLink />
      </Browser.OpenExternally>
    </>
  )
}

/** Whether agents may look at the page, after the tools it comes out with. */
function Agents() {
  const { tools, agents } = useBrowser()

  const label = agents.allowed
    ? 'Agents can inspect this page. Turn off'
    : 'Agents cannot inspect this page. Turn on'

  return (
    <>
      {tools?.connected === true && (tools.marking || !agents.allowed) ? (
        <>
          <div className="bg-border mx-1 h-4 w-px" />
          <Tooltip>
            <TooltipTrigger asChild>
              <Browser.AgentAccess
                render={
                  <Button
                    size="icon-sm"
                    variant={agents.allowed ? 'secondary' : 'ghost'}
                    className={agents.allowed ? 'text-brand bg-brand/15' : ''}
                  />
                }
              >
                <Bot />
              </Browser.AgentAccess>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        </>
      ) : null}
      <Browser.AgentRead className="text-muted-foreground ml-1 truncate text-[11px]" />
    </>
  )
}

function Comment() {
  const { tools } = useBrowser()

  const button = (
    <Browser.Comment
      render={<Button variant={tools?.marking === true ? 'secondary' : 'ghost'} size="sm" />}
      title={undefined}
    >
      {tools?.connected === true && tools.sent ? (
        <>
          <Check /> Added
        </>
      ) : (
        <>
          <MessageSquarePlus /> Comment
        </>
      )}
    </Browser.Comment>
  )

  // A button that is off hears no pointer, so what says why it is off goes around it.
  return tools?.connected === false ? <span title={tools.note ?? undefined}>{button}</span> : button
}

/**
 * Shuttle's whole bar for a browser: where it has been, an address to type, the page's width, and
 * the Comment button. It is over every browser in `Shuttle.Artifacts`, and goes in the `toolbar`
 * of `Shuttle.Artifact`, or inside `Browser.Root`.
 */
export function BrowserBar() {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">
      <Browser.Back render={<Button variant="ghost" size="icon-sm" />}>
        <ArrowLeft />
      </Browser.Back>
      <Browser.Forward render={<Button variant="ghost" size="icon-sm" />}>
        <ArrowRight />
      </Browser.Forward>
      <Reload />
      <Browser.Address className="min-w-0 flex-1">
        <Browser.AddressInput
          render={<Input className="h-7 w-full rounded-md font-mono text-[11px]" />}
        />
      </Browser.Address>
      <View />
      <div className="flex shrink-0 items-center gap-0.5 empty:hidden">
        <Browser.Saved className="text-muted-foreground px-1 text-[11px]" />
        <Browser.Source render={<Button size="icon-sm" variant="ghost" />}>
          <CodeXml />
        </Browser.Source>
        <Browser.Download data-slot="button" className={iconLink}>
          <Download />
        </Browser.Download>
        <Agents />
        <Comment />
      </div>
    </div>
  )
}

const pageName = (
  <Browser.PageName className="text-muted-foreground max-w-56 min-w-0 truncate px-1 font-mono text-[11px]" />
)

/**
 * Shuttle's bar for a page that is the session's to choose and a person looks at: what it is
 * called, or a choice once agents have opened several, and the marking tools in place of the
 * Comment button while they are out. `Shuttle.Artifact` has it unless given another `toolbar`.
 */
export function PageBar({
  name = pageName,
}: {
  /** Stands in the place of the page's name, or `null` for a page that is named beside it. */
  name?: ReactNode
}) {
  const { target, tools, pages } = useBrowser()

  if (target.trim() === '') {
    return null
  }

  const controls = (
    <>
      {pages.length < 2 ? (
        name
      ) : (
        <div className="flex min-w-0 items-center">
          <Browser.Pages />
        </div>
      )}
      <Reload />
      {/* On a phone the page is already phone-sized, and the bar has no room to spare. */}
      <div className="flex items-center max-sm:hidden">
        <View />
      </div>
    </>
  )

  // As tall as the bar it becomes, so the page does not move when it connects.
  if (tools?.connected !== true) {
    return (
      <div className="text-muted-foreground flex min-h-9 shrink-0 items-center gap-0.5 border-b px-3 py-1 pr-2 text-[11px]">
        {tools === null ? (
          <span className="min-w-0 flex-1 truncate" />
        ) : (
          <Browser.Note className="min-w-0 flex-1 truncate" />
        )}
        {controls}
      </div>
    )
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b px-2 py-1">
      {tools.marking ? <Browser.Tools /> : <Comment />}
      <Agents />
      <span className="ml-auto" />
      {controls}
      <Browser.Review />
    </div>
  )
}
