import { afterAll, beforeAll, expect, test } from 'bun:test'

import { booking, startSite } from './site'

let site: Awaited<ReturnType<typeof startSite>>

beforeAll(async () => {
  site = await startSite()
}, 20_000)

afterAll(() => site?.stop())

async function get(path: string) {
  const response = await fetch(`${site.url}${path}`)
  return { status: response.status, body: await response.json() }
}

async function post(path: string, body?: unknown) {
  const response = await fetch(`${site.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  return { status: response.status, body: await response.json() }
}

test('lists the boats', async () => {
  const { status, body } = await get('/api/boats')

  expect(status).toBe(200)
  expect(body).toMatchObject([
    { id: 'single', count: 8, pricePerHourCents: 2000 },
    { id: 'double', count: 5, pricePerHourCents: 3200 },
    { id: 'canoe', count: 3, pricePerHourCents: 3800 },
  ])
})

test('a booking takes its boats for its hours only', async () => {
  const date = '2031-07-01'
  const made = await post('/api/bookings', booking({ date }))

  expect(made.status).toBe(201)
  expect(made.body).toMatchObject({ ...booking({ date }), totalCents: 8000, status: 'booked' })

  const { body } = await get(`/api/availability?date=${date}`)

  expect(body.date).toBe(date)
  expect(Object.keys(body.boats.single)).toHaveLength(9)
  expect(body.boats.single).toMatchObject({ 9: 8, 10: 6, 11: 6, 12: 8, 17: 8 })
  expect(body.boats.double[10]).toBe(5)
})

test('three hours or more is 15% off', async () => {
  const date = '2031-07-02'
  const long = await post('/api/bookings', booking({ date, boat: 'canoe', hours: 3, quantity: 1 }))
  const short = await post('/api/bookings', booking({ date, boat: 'canoe', hours: 2, quantity: 1 }))

  expect(long.body.totalCents).toBe(9690)
  expect(short.body.totalCents).toBe(7600)
})

test('refuses a rental any hour of which is full, and books nothing', async () => {
  const date = '2031-07-03'

  await post(
    '/api/bookings',
    booking({ date, boat: 'canoe', startHour: 12, hours: 1, quantity: 2 }),
  )
  const refused = await post(
    '/api/bookings',
    booking({ date, boat: 'canoe', startHour: 10, hours: 4, quantity: 2 }),
  )

  expect(refused.status).toBe(409)
  expect(typeof refused.body.error).toBe('string')
  expect((await get(`/api/bookings?date=${date}`)).body).toHaveLength(1)
  expect((await get(`/api/availability?date=${date}`)).body.boats.canoe).toMatchObject({
    10: 3,
    12: 1,
  })
})

test('does not oversell when bookings arrive at once', async () => {
  const date = '2031-07-04'
  const all = await Promise.all(
    Array.from({ length: 6 }, () =>
      post('/api/bookings', booking({ date, boat: 'canoe', quantity: 1 })),
    ),
  )

  expect(all.filter((made) => made.status === 201)).toHaveLength(3)
  expect(all.filter((made) => made.status === 409)).toHaveLength(3)
})

for (const [why, change] of Object.entries({
  'an unknown boat': { boat: 'raft' },
  'a date that is not one': { date: '2031-02-30' },
  'a start before opening': { startHour: 8 },
  'an end after closing': { startHour: 17, hours: 2 },
  'no boats': { quantity: 0 },
  'half an hour': { hours: 1.5 },
  'a number in quotes': { quantity: '2' },
  'a blank name': { name: '  ' },
  'an email with nothing before the @': { email: '@example.com' },
})) {
  test(`refuses ${why}`, async () => {
    const { status, body } = await post('/api/bookings', booking(change))

    expect(status).toBe(400)
    expect(typeof body.error).toBe('string')
  })
}

test('refuses a body that is not JSON and an availability with no date', async () => {
  const broken = await fetch(`${site.url}/api/bookings`, { method: 'POST', body: '{' })

  expect(broken.status).toBe(400)
  expect((await get('/api/availability')).status).toBe(400)
  expect((await get('/api/availability?date=2031-13-01')).status).toBe(400)
})

test('cancelling frees the boats, twice is fine, and an unknown id is not found', async () => {
  const date = '2031-07-05'
  const late = await post('/api/bookings', booking({ date, startHour: 14 }))
  const early = await post('/api/bookings', booking({ date, startHour: 9 }))
  const path = `/api/bookings/${late.body.id}/cancel`

  expect(await post(path)).toMatchObject({ status: 200, body: { status: 'cancelled' } })
  expect(await post(path)).toMatchObject({ status: 200, body: { status: 'cancelled' } })
  expect((await get(`/api/availability?date=${date}`)).body.boats.single[14]).toBe(8)

  const listed = (await get(`/api/bookings?date=${date}`)).body

  expect(listed.map((made: { id: unknown }) => made.id)).toEqual([early.body.id, late.body.id])
  expect((await post('/api/bookings/999999/cancel')).status).toBe(404)
})
