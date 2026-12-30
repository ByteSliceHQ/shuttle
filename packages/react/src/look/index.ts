/**
 * Shuttle, as a host with no look of its own takes it:
 *
 *     <Shuttle.Provider host={host} router={router} identity={identity}>
 *       <Shuttle.Session id={sessionId}>
 *         <Shuttle.SessionHeader />
 *         <Shuttle.Conversation />
 *         <Shuttle.Composer />
 *         <Shuttle.Artifacts />
 *       </Shuttle.Session>
 *     </Shuttle.Provider>
 *
 * `Shuttle.SessionLayout` is Shuttle's own arrangement of the session's parts, for a host that wants the
 * whole thing. A host with a look of its own puts the parts together itself (`docs/parts.md`), inside
 * the same `Shuttle.Session`. Nothing here may use what a host cannot: import from `../public` and
 * `../ui` only.
 */
import { AppSidebarShell, PreviewFrame, Session, SessionPalette, ShuttleProvider } from '../public'
import { AgentsPanel } from './agents'
import { Artifact, SessionArtifacts } from './artifacts'
import { BrowserBar, PageBar } from './browser-bar'
import { ShuttleComposer } from './composer'
import { ShuttleConversation } from './conversation'
import { EventDetail, EventRow, EventsPanel } from './events'
import { CloudMachine } from './machine'
import { MentionMenu } from './mention-menu'
import { RecipientPicker } from './recipient-picker'
import { rows } from './rows'
import { QuestionCard } from './rows/question'
import { SessionHeader } from './session-header'
import { SessionLayout } from './session-layout'
import { Workspace } from './workspace'

export type { EventRowColumns } from './events'
export type { SessionLayoutProps } from './session-layout'

export const Shuttle = {
  Provider: ShuttleProvider,
  /**
   * The frame Shuttle's pages sit in: folders and sessions down the side, the page beside
   * them. A host with its own navigation leaves it out.
   */
  Shell: AppSidebarShell,
  /** Follows one session and gives it to the parts inside. */
  Session,
  /** Shuttle's own arrangement of everything below. */
  SessionLayout,
  SessionHeader,
  Agents: AgentsPanel,
  Conversation: ShuttleConversation,
  /**
   * What `Conversation` draws each kind of row with, whole, for a conversation of the host's own to
   * start from: `<Conversation.Rows rows={{ ...Shuttle.rows, user: MyMessage }} />`.
   */
  rows,
  /** What an agent asks, and the means to answer it, for a row of your own to put in its place. */
  QuestionCard,
  Composer: ShuttleComposer,
  /** What `@` offers and who a message is for, as `Composer` has them, for a message box of your own. */
  MentionMenu,
  RecipientPicker,
  Artifacts: SessionArtifacts,
  Events: EventsPanel,
  /**
   * One event as `Events` has it, for `<Events.Rows row={Shuttle.EventRow} />`, and the details of the
   * picked one. They go in an `Events.Root`, which may be of any log.
   */
  EventRow,
  EventDetail,
  /**
   * The person's own cloud machine and the way to delete it, for the page with their sign-ins. It
   * needs no session, and is not there for someone with no machine.
   */
  CloudMachine,
  Palette: SessionPalette,
  /**
   * A web page with Quilt's tools and screen sizes, outside a session: one on a preview origin,
   * or an HTML file given inline. It needs no session and no provider, only a `TooltipProvider`
   * above it.
   */
  PreviewFrame,
  /**
   * One of a session's artifacts on a page that is not a session view: its browser, say, which
   * follows the pages its agents open and hands what a person marks to the host. It needs
   * `Shuttle.Provider` and no `Shuttle.Session`.
   */
  Artifact,
  /** The whole bar of a browser, with an address to type: for a `toolbar`, or a `Browser.Root`. */
  BrowserBar,
  /** The bar of a page that is only looked at: its name, and the way to mark it. */
  PageBar,
  /** Every file of a session, what changed and the one in front: for `files`, or a `Files.Root`. */
  Workspace,
}
