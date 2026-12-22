import type { Booking } from './bookings'
import { BOATS, HOURS } from './rules'

const escape = (text: string) => Bun.escapeHTML(text)
const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`

const layout = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Fairwater Kayaks</title>
<link rel="stylesheet" href="/styles.css">
</head>
<body>
<header><a class="brand" href="/">Fairwater Kayaks</a><nav><a href="/book">Book</a></nav></header>
<main>${body}</main>
<footer>Open 9:00 to 18:00, every day.</footer>
</body>
</html>`

export const home = () =>
  layout(
    'Boats by the hour',
    `<section class="hero"><h1>An afternoon on quiet water</h1>
<p>Kayaks and canoes by the hour. Three hours or more is 15% off.</p>
<a class="button" href="/book">Book a boat</a></section>
<ul class="boats">${BOATS.map(
      (boat) =>
        `<li><h2>${boat.name}</h2><p class="price">${dollars(boat.pricePerHourCents)} <small>an hour</small></p><p>${boat.count} on the dock</p></li>`,
    ).join('')}</ul>`,
  )

export const book = (date: string) =>
  layout(
    'Book',
    `<h1>Book a boat</h1>
<form id="book">
<label>Boat <select name="boat">${BOATS.map((boat) => `<option value="${boat.id}">${boat.name}</option>`).join('')}</select></label>
<label>Date <input type="date" name="date" value="${date}" required></label>
<label>Start <select name="startHour">${HOURS.map((hour) => `<option value="${hour}">${hour}:00</option>`).join('')}</select></label>
<label>Hours <input type="number" name="hours" min="1" max="9" value="2" required></label>
<label>How many <input type="number" name="quantity" min="1" value="1" required></label>
<label>Name <input name="name" autocomplete="name" required></label>
<label>Email <input type="email" name="email" autocomplete="email" required></label>
<button>Book</button>
<p id="result" role="status"></p>
</form>
<h2>Free by hour</h2><ol id="free" class="hours"></ol>
<script type="module">
const form = document.querySelector('#book'), free = document.querySelector('#free'), result = document.querySelector('#result')
async function show() {
  const response = await fetch('/api/availability?date=' + encodeURIComponent(form.date.value))
  if (!response.ok) return
  const hours = (await response.json()).boats[form.boat.value]
  free.replaceChildren(...Object.entries(hours).map(([hour, left]) => {
    const item = document.createElement('li')
    item.textContent = hour + ':00 · ' + left + ' free'
    item.className = left === 0 ? 'full' : ''
    return item
  }))
}
form.addEventListener('change', show)
form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const fields = Object.fromEntries(new FormData(form))
  for (const name of ['startHour', 'hours', 'quantity']) fields[name] = Number(fields[name])
  const response = await fetch('/api/bookings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields) })
  const body = await response.json()
  result.className = response.ok ? 'good' : 'bad'
  result.textContent = response.ok ? 'Booked. Your number is ' + body.id + ' and the total is $' + (body.totalCents / 100).toFixed(2) + '.' : body.error
  await show()
})
await show()
</script>`,
  )

export const today = (date: string, bookings: readonly Booking[]) =>
  layout(
    'Today',
    `<h1>Bookings</h1>
<form><label>Date <input type="date" name="date" value="${escape(date)}" onchange="this.form.submit()"></label></form>
${bookings.length === 0 ? '<p>Nothing booked.</p>' : ''}
<ul class="bookings">${bookings
      .map(
        (
          made,
        ) => `<li class="${made.status}"><strong>${made.startHour}:00 to ${made.startHour + made.hours}:00</strong>
<span>${made.quantity} × ${escape(made.boat)}</span><span>${escape(made.name)}</span><span>${dollars(made.totalCents)}</span>
${made.status === 'booked' ? `<button data-cancel="${made.id}">Cancel</button>` : '<em>Cancelled</em>'}</li>`,
      )
      .join('')}</ul>
<script type="module">
for (const button of document.querySelectorAll('[data-cancel]')) button.addEventListener('click', async () => {
  await fetch('/api/bookings/' + button.dataset.cancel + '/cancel', { method: 'POST' })
  location.reload()
})
</script>`,
  )

export const missing = () => layout('Not found', '<h1>Nothing here</h1><p><a href="/">Home</a></p>')

export const STYLES = `:root { --ink: #12313b; --water: #0f6e7f; --foam: #f3f8f8; --line: #cfe0e2 }
* { box-sizing: border-box }
body { margin: 0; font: 17px/1.5 system-ui, sans-serif; color: var(--ink); background: var(--foam) }
header, footer, main { max-width: 60rem; margin: 0 auto; padding: 1rem }
header { display: flex; justify-content: space-between; align-items: center }
.brand { font-weight: 700; text-decoration: none; color: inherit }
a { color: var(--water) }
.hero { padding: 3rem 0 }
h1 { font-size: clamp(1.8rem, 6vw, 3rem); line-height: 1.1 }
.button, button { display: inline-block; padding: .7rem 1.2rem; border: 0; border-radius: .5rem; background: var(--water); color: #fff; font: inherit; text-decoration: none; cursor: pointer }
.boats, .bookings, .hours { list-style: none; padding: 0; display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)) }
.boats li, .bookings li, #book { background: #fff; border: 1px solid var(--line); border-radius: .75rem; padding: 1rem }
.bookings { grid-template-columns: 1fr }
.bookings li { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center }
.cancelled { opacity: .55 }
.hours { grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr)) }
.full { opacity: .45 }
.price { font-size: 1.5rem; font-weight: 700 }
#book { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)) }
label { display: grid; gap: .25rem }
input, select { font: inherit; padding: .6rem; border: 1px solid var(--line); border-radius: .4rem }
.good { color: #17693a } .bad { color: #a3271c }
`
