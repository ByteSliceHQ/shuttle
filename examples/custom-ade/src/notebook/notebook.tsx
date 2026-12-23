import { useState } from 'react'

import {
  Browser,
  Conversation,
  Header,
  Shuttle,
  useSteadySession,
  type ArtifactType,
  type SessionOpening,
} from '@shuttle/react'

import { Measured } from '../measured'
import { AtWork, entries } from './entries'
import { Log } from './log'
import { Prompt } from './prompt'
import { Sheets } from './sheets'

import './notebook.css'

/** What may lie beside the page: what Shuttle asks to open, and the whole log. */
type Beside = SessionOpening | { readonly kind: 'log' }

/**
 * A session as a page of a notebook. It has everything Shuttle's own page has and looks like none of
 * it: no bubbles, no cards, no icons and no tabs. Nothing here is a setting of Shuttle's; it is put
 * together from the same parts, and dressed in `notebook.css`.
 */
export function Notebook({
  id,
  artifactTypes,
}: {
  id: string
  artifactTypes: readonly ArtifactType[]
}) {
  // Where a file, a page or a step opens is this page's to say: one at a time, beside the entries.
  const [leaf, setLeaf] = useState<Beside | null>(null)

  return (
    <Shuttle.Session id={id} artifactTypes={artifactTypes} onOpen={setLeaf}>
      <div className="nb">
        <Measured id="header">
          <Masthead leaf={leaf} onOpen={setLeaf} />
        </Measured>
        <div className="nb-spread" data-open={leaf === null ? undefined : ''}>
          <main className="nb-page">
            <Measured id="conversation">
              <Conversation.Root>
                <Conversation.Rows
                  rows={entries}
                  working={AtWork}
                  className="nb-scroll"
                  rowClassName="nb-row"
                  paddingStart={20}
                  paddingEnd={20}
                  empty={<p className="nb-notice">Nothing is written here yet.</p>}
                >
                  <Conversation.Latest className="nb-latest">To the last entry</Conversation.Latest>
                </Conversation.Rows>
              </Conversation.Root>
            </Measured>
            <Measured id="composer">
              <Prompt />
            </Measured>
          </main>
          {leaf === null ? null : (
            <Measured id="artifacts">
              <Leaf id={id} leaf={leaf} onClose={() => setLeaf(null)} />
            </Measured>
          )}
        </div>
      </div>
      <Shuttle.Palette />
    </Shuttle.Session>
  )
}

/** The session's name, how it is, and what there is to look at, as words. */
function Masthead({
  leaf,
  onOpen,
}: {
  leaf: Beside | null
  onOpen: (leaf: Beside | null) => void
}) {
  const { artifactTypes } = useSteadySession()

  return (
    <Header.Root className="nb-head">
      <Header.Title className="nb-title" />
      <Header.Trail className="nb-title">
        {(steps) =>
          steps.map((step) =>
            step.current ? (
              <em key={step.threadId}>{step.label}</em>
            ) : (
              <span key={step.threadId ?? 'session'}>
                <Header.Step step={step} />
                {' / '}
              </span>
            ),
          )
        }
      </Header.Trail>
      <Header.Status className="nb-state" />
      <Header.Connection className="nb-state" />
      <nav aria-label="Beside the page" className="nb-contents">
        {artifactTypes
          .filter((type) => type.launcher !== undefined)
          .map(({ kind, label }) => {
            const shown = leaf?.kind === 'artifact' && leaf.artifact === kind

            return (
              <button
                key={kind}
                type="button"
                aria-pressed={shown}
                onClick={() => onOpen(shown ? null : { kind: 'artifact', artifact: kind })}
              >
                {label}
              </button>
            )
          })}
        <button
          type="button"
          aria-pressed={leaf?.kind === 'log'}
          onClick={() => onOpen(leaf?.kind === 'log' ? null : { kind: 'log' })}
        >
          Log
        </button>
      </nav>
    </Header.Root>
  )
}

/** What is open beside the page: an artifact, or the log. */
function Leaf({ id, leaf, onClose }: { id: string; leaf: Beside; onClose: () => void }) {
  const { artifactTypes, labelFor } = useSteadySession()

  const title =
    leaf.kind === 'log'
      ? 'Log'
      : leaf.kind === 'events'
        ? `What ${labelFor(leaf.threadId) ?? 'the agent'} did`
        : (leaf.target ??
          artifactTypes.find((type) => type.kind === leaf.artifact)?.label ??
          leaf.artifact)

  return (
    <aside className="nb-leaf">
      <header>
        <h2>{title}</h2>
        <button type="button" onClick={onClose}>
          Put away
        </button>
      </header>
      <div>
        {leaf.kind !== 'artifact' ? (
          <Log />
        ) : (
          <Shuttle.Artifact
            id={id}
            kind={leaf.artifact}
            target={leaf.target}
            artifactTypes={artifactTypes}
            toolbar={<PageLine />}
            files={<Sheets />}
            className="h-full"
          />
        )}
      </div>
    </aside>
  )
}

/** What stands over a page of the session's: where it is, and a way back, in words. */
function PageLine() {
  return (
    <div className="nb-bar">
      <Browser.Back />
      <Browser.Reload />
      <Browser.Address />
      <Browser.Comment />
      <Browser.OpenExternally />
    </div>
  )
}
