import { PreviewFrame } from '../features/preview/preview-frame'
import { Session } from '../features/sessions/session'
import { SessionHeader } from '../features/sessions/session-header'
import { SessionLayout } from '../features/sessions/session-layout'
/**
 * Shuttle, as parts. A host puts them together however it likes:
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
 * `Shuttle.SessionLayout` is Shuttle's own arrangement of the session's parts, for a host that
 * wants the whole thing. A part reads the session from `useSession()`, so anything a host
 * writes itself can sit beside them and read the same.
 */
import {
  SessionAgents,
  SessionArtifacts,
  SessionComposer,
  SessionConversation,
  SessionEvents,
  SessionPalette,
} from '../features/sessions/session-parts'
import { AppSidebarShell } from '../features/workspace/app-sidebar'
import { ShuttleProvider } from '../shuttle'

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
  Agents: SessionAgents,
  Conversation: SessionConversation,
  Composer: SessionComposer,
  Artifacts: SessionArtifacts,
  Events: SessionEvents,
  Palette: SessionPalette,
  /**
   * Any web page on a preview origin with Quilt's tools and screen sizes, outside a session.
   * It needs no session and no provider, only a `TooltipProvider` above it.
   */
  PreviewFrame,
}

export {
  defaultArtifactTypes,
  type ArtifactType,
  type ArtifactViewProps,
} from '../features/artifacts/artifact-types'
export {
  previewSizes,
  type PreviewFrameHandle,
  type PreviewFrameOptions,
  type PreviewFrameProps,
  type PreviewMessages,
} from '../features/preview/preview-frame'
export type {
  PreviewMessageResult,
  PreviewMessageSchema,
  PreviewSend,
} from '../features/preview/preview-context'
export type { ComposerMessage } from '../features/sessions/composer'
export {
  useSession,
  useSteadySession,
  useStreamingTurns,
  type SessionProps,
  type SessionValue,
  type SteadySession,
} from '../features/sessions/session'
export type { SessionActivity } from '../features/sessions/session-activity'
export type { SessionLayoutProps } from '../features/sessions/session-layout'
