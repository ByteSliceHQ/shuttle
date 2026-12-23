/**
 * The parts a session is made of, and what a host reads to write its own. See `docs/parts.md`.
 *
 * These draw whole widgets, which Shuttle's look and a host both place as they are.
 */
export { Artifact } from '../features/artifacts/artifact'
export { PreviewFrame } from '../features/preview/preview-frame'
export { Session } from '../features/sessions/session'
export { SessionAgents, SessionEvents, SessionPalette } from '../features/sessions/session-parts'
// Until each is split into parts, with its look in `src/look`.
export { SessionComposer, SessionConversation } from '../features/sessions/session-parts'

export {
  Artifacts,
  useArtifactTabs,
  type ArtifactLauncher,
  type ArtifactTabs,
  type ArtifactTabView,
} from './artifacts'
export { Browser } from './browser'
export { Header, type TrailStep } from './header'
export { mergeProps, useRender, type PartProps } from './part'
export type { TriggerProps } from './trigger'
export type { ArtifactProps } from '../features/artifacts/artifact'
export {
  defaultArtifactTypes,
  type ArtifactType,
  type ArtifactViewProps,
} from '../features/artifacts/artifact-types'
export {
  useBrowser,
  type BrowserRootProps,
  type BrowserValue,
} from '../features/artifacts/browser-root'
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
export type { QuiltControl } from '../features/preview/quilt-tools'
export type { Command as PaletteCommand } from '../components/command-palette'
export type { ArtifactTabKind } from '../features/workspace/workspace'
export type { ComposerMessage } from '../features/sessions/composer'
export {
  useSession,
  useSessionProgress,
  useSteadySession,
  useStreamingTurns,
  type ArtifactFocus,
  type SessionOpening,
  type SessionProps,
  type SessionValue,
  type SteadySession,
} from '../features/sessions/session'
export { useSessionPulls, type SessionPulls } from '../features/sessions/session-pulls'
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
