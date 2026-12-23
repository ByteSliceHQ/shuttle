/**
 * Shuttle, as a library of React parts. A host makes a `ShuttleHost` for its backend, wraps
 * its pages in `<Shuttle.Provider>`, and puts the parts together however it likes. Shuttle's
 * own web app (`apps/web`) is one such host.
 *
 * `@shuttle/react/ui` has the plain controls the parts are drawn with, and
 * `@shuttle/react/theme.css` the tokens and styles they need.
 */
export * from './public'
export { Shuttle, type EventRowColumns, type SessionLayoutProps } from './look'
