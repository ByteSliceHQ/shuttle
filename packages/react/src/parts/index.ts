/**
 * The parts a session is made of, and what a host reads to write its own. See `docs/parts.md`.
 *
 * These draw whole widgets, which Shuttle's look and a host both place as they are.
 */
export { Artifact } from '../features/artifacts/artifact'
export { PreviewFrame } from '../features/preview/preview-frame'
export { Session } from '../features/sessions/session'
export { SessionPalette } from '../features/sessions/session-parts'
// Until each is split into parts, with its look in `src/look`.
export * from './composer'
export * from './conversation'
export * from './machine'
export * from './questions'
export { SessionComposer, useSessionComposerState } from './session-composer'
export type {
  AppendDraft,
  ComposerAgentChoice,
  ComposerCapture,
  ComposerMember,
  ComposerMessage,
  ComposerModelChoice,
  ComposerRecipient,
  ComposerSignIn,
  SessionComposerOptions,
  SessionComposerValue,
} from '../features/sessions/use-session-composer'
export type { MentionGroup, MentionOption } from '../features/sessions/mentions/mention-options'
export type { MentionMenuState } from '../features/sessions/mentions/use-composer-mentions'
export {
  Artifacts,
  useArtifactTabs,
  type ArtifactLauncher,
  type ArtifactTabs,
  type ArtifactTabView,
} from './artifacts'
export { Browser } from './browser'
export { Files, OpenFile, type FileRowProps, type Stray } from './files'
export {
  useFiles,
  useFilesHistory,
  useFilesSource,
  type FilesComparison,
  type FilesPull,
  type FilesRootProps,
  type FilesSource,
  type FilesValue,
  type FileTab,
} from '../features/artifacts/files-root'
export {
  useOpenFile,
  type FileLayout,
  type FileView,
  type OpenFileRootProps,
  type OpenFileValue,
} from '../features/artifacts/open-file-root'
export type { Word } from '../features/artifacts/comparison-words'
export type { FilesHistory, HistoryPull, HistoryStop } from '../features/artifacts/files-history'
export type { PullFact } from '../features/artifacts/pull-facts'
export { changeLabels } from '../features/artifacts/change-status'
export { quickOpenShortcut } from '../features/artifacts/file-quick-open'
export type { WorkspaceRepo } from '../features/artifacts/sandbox'
export type { WorkspaceFilter, WorkspaceNode } from '../features/workspace/workspace-tree'
export * from './agents'
export * from './events'
export type { SessionEvent } from '../features/events/event-catalog'
export type { ThreadActivityTone } from '../features/sessions/session-activity'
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
// The whole widgets a row of the conversation is made with, for a row of the host's own.
export { AgentAvatar } from '../features/sessions/agent-avatar'
export {
  agentRole,
  type AgentIdentity,
  type AgentRole,
  type AgentWork,
} from '../features/sessions/agents'
export { MediaStrip, MediaTile } from '../features/sessions/media-strip'
export { MentionText } from '../features/sessions/mentions/text'
export {
  callProgress,
  type RecruitedAgent,
  type ToolCallItem,
} from '../features/sessions/session-feed'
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
