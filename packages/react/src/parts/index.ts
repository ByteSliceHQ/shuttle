import { Artifact } from '../features/artifacts/artifact'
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
}

export type { ArtifactProps } from '../features/artifacts/artifact'
export {
  defaultArtifactTypes,
  type ArtifactAddress,
  type ArtifactType,
  type ArtifactViewProps,
} from '../features/artifacts/artifact-types'
export { planStanding, type PlanStanding } from '../features/artifacts/plan-viewer'
export { previewUrl, type PreviewBackend } from '../features/artifacts/sandbox'
export {
  previewSizes,
  type PreviewFile,
  type PreviewFrameHandle,
  type PreviewFrameOptions,
  type PreviewFrameProps,
  type PreviewMessages,
  type PreviewSource,
} from '../features/preview/preview-frame'
export type {
  PreviewMessageResult,
  PreviewMessageSchema,
  MarksChange,
  PageMarks,
  PreviewSend,
} from '../features/preview/preview-context'
export type { ComposerMessage } from '../features/sessions/composer'
export {
  useSession,
  useSessionProgress,
  useSteadySession,
  useStreamingTurns,
  type ArtifactFocus,
  type SessionProps,
  type SessionValue,
  type SteadySession,
} from '../features/sessions/session'
export { useRunSteps, type RunStep } from '../features/sessions/run-step'
export type { SessionActivity } from '../features/sessions/session-activity'
export {
  previewAddress,
  previewName,
  useRunProgress,
  type OpenedPreview,
  type PlanItem,
  type PlanItemStatus,
  type PreviewTarget,
  type SessionAgent,
  type SessionPlan,
  type SessionProgress,
  type SessionProgressKey,
  type SessionPullRequest,
} from '../features/sessions/session-progress'
export type { SessionLayoutProps } from '../features/sessions/session-layout'
