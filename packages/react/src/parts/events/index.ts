/** The events of a session, or of any log, as parts. See `docs/parts.md`. */
import { Latest } from '../conversation/list'
import * as event from './event'
import * as list from './list'
import { Root } from './root'

export const Events = {
  Root,
  Count: list.Count,
  Search: list.Search,
  Families: list.Families,
  ToggleFamily: list.ToggleFamily,
  ToggleDeltas: list.ToggleDeltas,
  Scope: list.Scope,
  Everyone: list.Everyone,
  Follow: list.Follow,
  Rows: list.Rows,
  Latest,
  Row: event.Row,
  Item: event.Item,
  Seq: event.Seq,
  Time: event.Time,
  Type: event.Type,
  Family: event.Family,
  Summary: event.Summary,
  Agent: event.Agent,
  Detail: event.Detail,
  CloseDetail: event.CloseDetail,
  Payload: event.Payload,
  Envelope: event.Envelope,
}

export {
  useEvent,
  useEventFilter,
  useEvents,
  type EventFamily,
  type EventFilter,
  type EventsValue,
  type EventValue,
} from './context'
export type { EventState, EventWords } from './event'
export type { EventRowProps, EventsCount, EventsRowsProps, EventsScope } from './list'
export type { EventsRootProps } from './root'
