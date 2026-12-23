import { Composer, SessionComposer, useSession, useSessionComposerState } from '@shuttle/react'

/**
 * Where the reader writes. It is the session's whole message box (files, `@`, asking beside the work,
 * interrupting, the model) and none of it is a button with an icon.
 */
export function Prompt() {
  return (
    <SessionComposer.Root>
      <div className="nb-prompt">
        <div className="nb-entry">
          <Addressee />
          <Composer.Form className="nb-line">
            <SessionComposer.SignIn />
            <SessionComposer.Mentions className="nb-offers">
              {({ groups }) =>
                groups.flatMap(({ options }) =>
                  options.map((option) => (
                    <SessionComposer.Mention key={`${option.kind}:${option.id}`} option={option}>
                      {option.label}
                    </SessionComposer.Mention>
                  )),
                )
              }
            </SessionComposer.Mentions>
            <Composer.Input className="nb-field" />
            <Composer.Files className="nb-aside">
              {(file, remove) => (
                <span key={file.key}>
                  With {file.name} (
                  <button type="button" onClick={remove}>
                    leave it out
                  </button>
                  ).{' '}
                </span>
              )}
            </Composer.Files>
            <Composer.Error className="nb-aside nb-failed" />
            <div className="nb-foot">
              <Composer.Submit>Send</Composer.Submit>
              <Composer.Interrupt>Send now, and stop what it is doing</Composer.Interrupt>
              <Composer.Stop>Stop</Composer.Stop>
              <Composer.Attach>Attach</Composer.Attach>
              <SessionComposer.Aside
                render={(props, { asking }) => (
                  <button {...props}>{asking ? 'Asking on the side' : 'Ask on the side'}</button>
                )}
              />
              <SessionComposer.ModelPicker />
              <Facts />
            </div>
          </Composer.Form>
        </div>
      </div>
    </SessionComposer.Root>
  )
}

/** Who a message goes to, in the margin where the names are. */
function Addressee() {
  const { recipient } = useSessionComposerState()
  const to = recipient.agent?.label ?? recipient.member?.label ?? recipient.lead

  return (
    <div>
      <span className="nb-who">to {to}</span>
    </div>
  )
}

/** A part of this host's own, reading the same session the others do. */
function Facts() {
  const { team, identities, events } = useSession()

  return (
    <span data-status-strip className="nb-facts">
      {team?.label ?? 'No team yet'}, {identities.size} agents, {events.length} events
    </span>
  )
}
