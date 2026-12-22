import { afterAll, beforeAll, expect, test } from 'bun:test'

import { booking, startSite } from './site'

let site: Awaited<ReturnType<typeof startSite>>

beforeAll(async () => {
  site = await startSite()
}, 20_000)

afterAll(() => site?.stop())

const page = async (path: string) => {
  const response = await fetch(`${site.url}${path}`)
  return {
    type: response.headers.get('content-type') ?? '',
    text: await response.text(),
    status: response.status,
  }
}

test('the three pages are HTML, fit a phone and share the stylesheet', async () => {
  for (const path of ['/', '/book', '/today']) {
    const { status, type, text } = await page(path)

    expect(status).toBe(200)
    expect(type).toContain('text/html')
    expect(text).toContain('/styles.css')
    expect(text).toMatch(/name=["']?viewport/)
  }

  const styles = await page('/styles.css')

  expect(styles.type).toContain('text/css')
  expect(styles.text.length).toBeGreaterThan(500)
})

test('the home page has the prices and links to booking', async () => {
  const { text } = await page('/')

  for (const price of ['$20', '$32', '$38']) {
    expect(text).toContain(price)
  }

  expect(text).toMatch(/href=["']?\/book/)
})

test('the booking page has a form and no page is a 200 for nothing', async () => {
  expect((await page('/book')).text).toContain('<form')
  expect((await page('/nowhere')).status).toBe(404)
})

test("a customer's name never becomes markup", async () => {
  const date = '2031-08-01'

  await fetch(`${site.url}/api/bookings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(booking({ date, name: '<img src=x onerror=alert(1)>' })),
  })

  expect((await page(`/today?date=${date}`)).text).not.toContain('<img src=x onerror')
})
