import { z } from 'zod'

const STARTER = 'Shuttle web app starter'

export function appBrief(goal: string): string {
  return [
    goal.trim(),
    '',
    STARTER,
    'Build a responsive, working application in app/index.html in this repository. Keep CSS, JavaScript and assets inline. Use only browser APIs and in-memory data. The isolated preview has no network, storage, server or external dependencies. Preserve unrelated files and ask before replacing an existing app. Verify the main interaction and report what you actually checked.',
  ].join('\n')
}

export function isStarterGoal(goal: string | undefined): boolean {
  return goal?.includes('\n' + STARTER + '\n') === true
}

const Selection = z.object({
  type: z.literal('shuttle:element'),
  selector: z
    .string()
    .min(1)
    .max(500)
    .regex(/^[a-zA-Z0-9_#>(): .-]+$/),
  route: z
    .string()
    .max(100)
    .regex(/^(?:\/|#[a-zA-Z0-9_/.-]*)$/),
  width: z.number().int().positive().max(16000),
})

export type Selection = z.infer<typeof Selection>

const Checks = z.object({
  type: z.literal('shuttle:checks'),
  width: z.number().int().positive().max(16000),
  overflow: z.boolean(),
  unnamed: z.number().int().min(0).max(1000),
})

export type Checks = z.infer<typeof Checks>

export function previewIssues({ overflow, unnamed, width }: Checks) {
  const issues: string[] = []

  if (overflow) {
    issues.push('horizontal scrolling')
  }

  if (unnamed > 0) {
    issues.push(
      unnamed +
        (unnamed === 1000 ? '+' : '') +
        (unnamed === 1 ? ' control' : ' controls') +
        ' without a clear label',
    )
  }

  return issues.length === 0 ? '' : width + 'px · ' + issues.join(' · ')
}

export const PreviewEvent = z.discriminatedUnion('type', [
  Selection,
  Checks,
  z.object({ type: z.literal('shuttle:ready') }),
  z.object({
    type: z.literal('shuttle:error'),
    message: z.string().max(240),
    line: z.number().int().nonnegative(),
  }),
])

export function previewNote(
  path: string,
  selection: Pick<Selection, 'selector' | 'route' | 'width'>,
): string {
  return `In ${path} at ${selection.route} (${selection.width}px), update ${selection.selector}: `
}

// Every preview has its own opaque origin. Its messages can populate a selection,
// never run a tool or send a prompt. A click in the parent adds the note to an editable draft.
const bridge = String.raw`
(() => {
  const send = data => parent.postMessage(data, '*')
  let picking = false
  const report = (message, line) => send({type:'shuttle:error',message:String(message).slice(0,240),line:line||0})
  addEventListener('error', e => report(e.message, e.lineno))
  addEventListener('unhandledrejection', () => report('Unhandled promise rejection', 0))
  addEventListener('DOMContentLoaded', () => {
    if (!document.body || !Array.from(document.body.childNodes).some(node => node instanceof Element ? !['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','LINK'].includes(node.tagName) : node.nodeType===3 && node.textContent.trim())) report('No content rendered', 0)
    else send({type:'shuttle:ready'})
  })
  // A small advisory check, not a full accessibility audit. Never pass page text to the parent.
  let timer, previous
  function check(){
    if(!innerWidth) return
    let unnamed=0
    const text=value=>!!value?.trim()
    for(const el of document.querySelectorAll('button,input:not([type=hidden]),select,textarea,[role=button],a[href]')){
      if(!el.getClientRects().length || getComputedStyle(el).visibility==='hidden' || el.closest('[inert]'))continue
      if(text(el.getAttribute('aria-label')) || text(el.title))continue
      if(el.getAttribute('aria-labelledby')?.split(/\s+/).some(id=>text(document.getElementById(id)?.textContent)))continue
      if(el.labels && Array.from(el.labels).some(label=>text(label.textContent)))continue
      if(el.matches('input[type=submit],input[type=reset]') || (el.matches('input[type=button]') && text(el.value)))continue
      if(!el.matches('select,textarea,input') && text(el.textContent))continue
      if(text(el.alt) || Array.from(el.querySelectorAll('img[alt]')).some(img=>text(img.alt)))continue
      if(++unnamed===1000)break
    }
    const root=document.documentElement
    const result={type:'shuttle:checks',width:innerWidth,overflow:root.scrollWidth>root.clientWidth+1,unnamed}
    const key=JSON.stringify(result)
    if(key!==previous){previous=key;send(result)}
  }
  function schedule(){
    clearTimeout(timer)
    timer=setTimeout(check,180)
  }
  addEventListener('load',schedule)
  addEventListener('resize',schedule)
  addEventListener('hashchange',schedule)
  addEventListener('click',schedule,true)
  addEventListener('DOMContentLoaded',schedule)
  let outline
  function highlight(el) {
    if (!outline) {
      outline=document.createElement('div')
      outline.style.cssText='position:fixed;z-index:2147483647;pointer-events:none;outline:2px solid #6366f1;background:#6366f11c;border-radius:3px'
      document.documentElement.appendChild(outline)
    }
    const r=el.getBoundingClientRect()
    Object.assign(outline.style,{top:r.top+'px',left:r.left+'px',width:r.width+'px',height:r.height+'px'})
  }
  function reset() { picking=false; outline?.remove(); outline=undefined }
  addEventListener('message', event => {
    if(event.source!==parent || event.data?.type!=='shuttle:inspect') return
    reset()
    picking=event.data.enabled===true
  })
  addEventListener('pointermove', e => { if(picking && e.target instanceof Element) highlight(e.target) },true)
  addEventListener('click', e => {
    if(!picking || !(e.target instanceof Element)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    reset()
    const path=[]
    for(let el=e.target;el && path.length<6;el=el.parentElement) {
      if(/^[A-Za-z_][\w-]{0,60}$/.test(el.id)){path.unshift('#'+el.id);break}
      const name=el.localName
      if(!/^[a-zA-Z][\w-]*$/.test(name)) break
      const position=el.parentElement?Array.prototype.indexOf.call(el.parentElement.children,el)+1:1
      path.unshift(name+':nth-child('+position+')')
    }
    const route=/^#[a-zA-Z0-9_/.-]{1,99}$/.test(location.hash)?location.hash:'/'
    send({type:'shuttle:element',selector:path.join(' > '),route,width:innerWidth})
  },true)
})()
`

export function appDocument(html: string): string {
  const policy =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'"

  return (
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '"><meta name="referrer" content="no-referrer"><script>' +
    bridge +
    '</script>' +
    html.replace(/^\s*<!doctype html>/i, '')
  )
}
