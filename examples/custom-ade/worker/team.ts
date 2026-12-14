import { defineShuttleAgent, defineTeam, teams, type ShuttleHost } from '@shuttle/engine'

/**
 * This host's own agent: it reads a codebase and writes up how it fits together, and changes
 * nothing. Its label and description are what the session's parts show for it; its icon is the
 * page's to give, in `src/main.tsx`.
 */
export const cartographer = defineShuttleAgent({
  name: 'cartographer',
  label: 'Cartographer',
  description: 'Reads the code and maps how it fits together, changing nothing',
  conversational: true,
  readOnly: true,
  turnLimited: false,
  instructions: ({ shuttle }) => [
    'You are the cartographer of this session. People ask you how a codebase fits together, and you answer from what you read in the session worktree: which modules there are, what each owns, and how a request travels through them.',
    'You change nothing. Say which files you read for each claim, and say so when you are inferring.',
    shuttle.sandbox,
    shuttle.sharing,
  ],
  tools: ({ shuttle }) => [shuttle.files, shuttle.share, shuttle.history],
})

/**
 * A team of this host's own: the cartographer alone, taking every message as it was written.
 * Nothing labels a message first and nobody answers beside it, so the message box offers
 * neither a kind to pick nor a way to ask without interrupting.
 */
export const survey = defineTeam({
  name: 'survey',
  label: 'One cartographer',
  lead: cartographer,
  messages: { kind: 'direct' },
})

/**
 * A host that offers the survey team beside Shuttle's conducted one. A Worker that serves this
 * example passes its own host through this before handing it to `serveShuttle` and its run.
 */
export function withSurveyTeam(host: ShuttleHost): ShuttleHost {
  return { ...host, teams: [survey, teams.conducted()], defaultTeam: survey.name }
}
