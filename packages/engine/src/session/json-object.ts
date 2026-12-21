import type { RepoRef } from '@shuttle/core/repo-ref'
import type { PlanItem } from '@shuttle/core/session'
import type { SessionEnvironment } from '@shuttle/sandbox/environment'
import type { JsonValue } from '@swirls/looms/core'

/**
 * A JSON object under construction: keys are added only when there is a value for them, so an
 * absent field stays absent on the wire instead of being sent as `undefined`.
 */
export type JsonObjectBuilder = { [key: string]: JsonValue }

/** A repository as JSON, for an effect's input or an event. */
export function repoRefJson(repo: RepoRef) {
  const origin: JsonObjectBuilder =
    repo.origin.kind === 'github'
      ? {
          kind: 'github',
          owner: repo.origin.owner,
          name: repo.origin.name,
          repositoryId: repo.origin.repositoryId,
          installationId: repo.origin.installationId,
        }
      : { kind: repo.origin.kind }

  return {
    id: repo.id,
    dir: repo.dir,
    label: repo.label,
    defaultBranch: repo.defaultBranch,
    private: repo.private,
    origin,
    store: repo.store === null ? null : { repoName: repo.store.repoName },
    hostRef: repo.hostRef,
  } satisfies JsonObjectBuilder
}

/** A session's environment as JSON: names and commands only. */
export function environmentJson(environment: SessionEnvironment) {
  return {
    scope: environment.scope,
    setup: environment.setup.map((entry) => ({ repo: entry.repo, command: entry.command })),
    env: [...environment.env],
  } satisfies JsonObjectBuilder
}

/** A plan item as JSON, for an effect's input or an event. */
export function planItemJson(item: PlanItem) {
  const json = { id: item.id, title: item.title, status: item.status }

  return (
    item.detail === undefined ? json : { ...json, detail: item.detail }
  ) satisfies JsonObjectBuilder
}
