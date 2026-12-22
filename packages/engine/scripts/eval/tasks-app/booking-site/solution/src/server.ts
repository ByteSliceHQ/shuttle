import { Bookings } from './bookings'
import * as pages from './pages'
import { BOATS, isDate, readRequest } from './rules'

const bookings = new Bookings(process.env.DATABASE ?? './fairwater.sqlite')
const today = () => new Date().toLocaleDateString('en-CA')

const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })

const refuse = (error: string, status: number) => Response.json({ error }, { status })
const dateOf = (request: Request) => new URL(request.url).searchParams.get('date')

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  hostname: '0.0.0.0',
  routes: {
    '/': () => html(pages.home()),
    '/book': () => html(pages.book(today())),
    '/today': (request) => {
      const asked = dateOf(request)
      const date = isDate(asked) ? asked : today()

      return html(pages.today(date, bookings.on(date)))
    },
    '/styles.css': () =>
      new Response(pages.STYLES, { headers: { 'content-type': 'text/css; charset=utf-8' } }),
    '/api/boats': () => Response.json(BOATS),
    '/api/availability': (request) => {
      const date = dateOf(request)

      return isDate(date)
        ? Response.json(bookings.availability(date))
        : refuse('Choose a real date.', 400)
    },
    '/api/bookings': {
      GET: (request) => {
        const date = dateOf(request)

        return isDate(date) ? Response.json(bookings.on(date)) : refuse('Choose a real date.', 400)
      },
      POST: async (request) => {
        const read = readRequest(await request.json().catch(() => null))

        if ('error' in read) {
          return refuse(read.error, 400)
        }

        const made = bookings.book(read)

        return made === null
          ? refuse('Too few of those boats are free then.', 409)
          : Response.json(made, { status: 201 })
      },
    },
    '/api/bookings/:id/cancel': {
      POST: (request) => {
        const cancelled = bookings.cancel(Number(request.params.id))

        return cancelled === null ? refuse('No such booking.', 404) : Response.json(cancelled)
      },
    },
  },
  fetch: () => html(pages.missing(), 404),
})

console.log(`Fairwater Kayaks on ${server.url}`)
