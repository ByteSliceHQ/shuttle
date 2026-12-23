import { Agents, Events, type AgentRowProps, type EventRowProps } from '@shuttle/react'

function Who({ agent }: AgentRowProps) {
  return (
    <Agents.Row agent={agent} render={<Agents.Item />}>
      <Agents.Name /> <Agents.Activity className="nb-state" />
    </Agents.Row>
  )
}

function Happened({ event }: EventRowProps) {
  return (
    <Events.Row event={event} render={<Events.Item />} className="nb-happened">
      <Events.Time />
      <Events.Summary />
    </Events.Row>
  )
}

/** What happened, a line to each thing, and the agents it can be narrowed to, in a line of names. */
export function Log() {
  return (
    <div className="nb-log">
      <Agents.Root className="nb-bar">
        <Agents.All>Everyone</Agents.All>
        <Agents.Rows row={Who} />
      </Agents.Root>
      <Events.Root className="nb-events">
        <div className="nb-bar">
          <Events.Search placeholder="Look for something" />
          <Events.Count />
        </div>
        <Events.Rows
          row={Happened}
          estimateSize={30}
          itemClassName="nb-line-of-log"
          empty={<p className="nb-notice">Nothing like that.</p>}
        />
        <Events.Detail className="nb-carried">
          <p className="nb-bar">
            <Events.Type />
            <Events.CloseDetail>Close</Events.CloseDetail>
          </p>
          <Events.Payload />
        </Events.Detail>
      </Events.Root>
    </div>
  )
}
