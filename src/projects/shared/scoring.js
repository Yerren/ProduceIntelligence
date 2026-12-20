import PUBLIC_KEYS from '../../../public-keys.json'

// Sending drawings to the worker to be scored, shared by the Just For Fun drawing games.
//
// Every score costs a call to Jev, so the worker only takes drawings from a session that passed a
// Turnstile check, and only so many a second from each (see worker/index.js). The page keeps under
// that limit itself: drawings go out at most one every MIN_GAP_MS, and one still waiting when a
// newer one comes along is skipped, so the score that comes back is always for the latest drawing.

// The worker allows 50 drawings per 10 seconds per session (wrangler.jsonc); this spacing stays a
// little under 5 a second, so clocks drifting apart doesn't trip the limit.
const MIN_GAP_MS = 220
// How long to hold off after the worker turns a drawing away for being over the limit anyway.
const RETRY_MS = 1000

// Turnstile's site key (public, see public-keys.json). Locally, Cloudflare's test key, which always
// passes, stands in for it, to go with the test secret key in .dev.vars (see README).
const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
const SITE_KEY = LOCAL ? '1x00000000000000000000AA' : PUBLIC_KEYS.turnstileSiteKey

// The local dev server has no worker behind /api: it 404s, and GETs come back as the app's own page.
const noDevWorker = res => import.meta.env.DEV && (res.status === 404 || res.headers.get('Content-Type')?.startsWith('text/html'))

// Resolves once the page has a session (in a cookie only the worker reads), from an earlier visit or
// a Turnstile check now; rejects if the check fails. Shared by everything on the page.
let ready = null
let hasSession = false

export function session() {
  ready ??= startSession(false)
  return ready
}

// Gets a new session after the worker said the one `stale` (from session()) was missing or expired.
// Several drawings finding out at once only start one check.
function renewSession(stale) {
  if (ready === stale) {
    hasSession = false
    ready = startSession(true)
  }
  return ready
}

async function startSession(known) {
  // Skips asking whether there's already one when the worker's just said there isn't.
  if (!known) {
    const res = await fetch('/api/session')
    if (noDevWorker(res) || (res.ok && (await res.json()).session)) {
      hasSession = true
      return
    }
  }
  try {
    const res = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: await turnstileToken() }),
    })
    if (!res.ok) throw new Error(`session failed: ${res.status}`)
    hasSession = true
  } catch (err) {
    showFailure()
    throw err
  }
}

let turnstileScript = null

function loadTurnstile() {
  turnstileScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    script.onload = resolve
    script.onerror = () => reject(new Error('Turnstile failed to load'))
    document.head.append(script)
  })
  return turnstileScript
}

// The box at the bottom of the page that Turnstile shows its checkbox in, only if it needs one
// (managed mode), and that says so if the check fails.
function overlay() {
  let box = document.getElementById('turnstile-overlay')
  if (!box) {
    box = document.createElement('div')
    box.id = 'turnstile-overlay'
    Object.assign(box.style, { position: 'fixed', bottom: '16px', left: '50%', transform: 'translateX(-50%)', zIndex: 1000 })
    document.body.append(box)
  }
  return box
}

async function turnstileToken() {
  await loadTurnstile()
  const box = overlay()
  const slot = document.createElement('div')
  box.append(slot)
  return new Promise((resolve, reject) => {
    const widget = window.turnstile.render(slot, {
      sitekey: SITE_KEY,
      appearance: 'interaction-only',
      callback: token => {
        resolve(token)
        window.turnstile.remove(widget)
        slot.remove()
      },
      'error-callback': code => {
        reject(new Error(`Turnstile error ${code}`))
        window.turnstile.remove(widget)
        slot.remove()
      },
    })
  })
}

function showFailure() {
  const box = overlay()
  box.replaceChildren()
  const message = document.createElement('p')
  message.textContent = "Couldn't check you're human, so drawings can't be scored. Refresh the page to try again."
  Object.assign(message.style, {
    background: '#ffffff', color: '#000000', border: '2px solid #000000', padding: '8px 12px',
    fontFamily: 'system-ui, sans-serif', fontSize: '16px', maxWidth: '24rem', textAlign: 'center',
  })
  box.append(message)
}

// Sends drawings to `url` to be scored, at most one every MIN_GAP_MS. submit() queues one, replacing
// any still waiting, and each drawing that won't be scored (skipped, cancelled or failed) is passed
// to `onUnscored`. Every submitted drawing counts as one brush stroke: each drawing sent says how
// many it covers (X-Strokes), so the worker still counts the skipped ones.
export function createScoringQueue({ url, onUnscored }) {
  // The drawing waiting to go: { id, image, headers, onScore }.
  let pending = null
  // Strokes not yet counted by the worker, for the next drawing it takes.
  let carried = 0
  // When the next drawing can go, and the timer waiting for then.
  let nextAt = 0
  let timer = null
  let waitingForSession = false
  // Ids on their way, and those of them cancelled since, so a refused one isn't sent again.
  const inFlight = new Set()
  const cancelled = new Set()
  // Bumped by reset(), so replies and retries from before it are dropped.
  let generation = 0

  function schedule() {
    if (pending === null || timer !== null || waitingForSession) return
    const wait = nextAt - Date.now()
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = null
        schedule()
      }, wait)
      return
    }
    // While the Turnstile check runs, drawings keep replacing each other, and only the last goes.
    if (!hasSession) {
      waitingForSession = true
      const gen = generation
      session().then(
        () => {
          waitingForSession = false
          schedule()
        },
        () => {
          waitingForSession = false
          if (gen === generation && pending !== null) {
            onUnscored(pending.id)
            pending = null
          }
        },
      )
      return
    }
    const item = pending
    const strokes = carried
    pending = null
    carried = 0
    nextAt = Date.now() + MIN_GAP_MS
    inFlight.add(item.id)
    send(item, strokes, generation).finally(() => {
      inFlight.delete(item.id)
      cancelled.delete(item.id)
    })
  }

  async function send(item, strokes, gen) {
    const sessionUsed = ready
    try {
      const [dataUrl, headers] = await Promise.all([item.image, item.headers])
      const image = await (await fetch(dataUrl)).blob()
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'image/png', 'X-Strokes': String(strokes), ...headers },
        body: image,
      })
      if (gen !== generation) return
      // Turned away without being counted: the strokes go with the next drawing, which is this one
      // again unless a newer one is already waiting.
      if (res.status === 401 || res.status === 429) {
        carried += strokes
        if (res.status === 401) renewSession(sessionUsed).catch(() => {})
        else nextAt = Math.max(nextAt, Date.now() + RETRY_MS)
        if (pending === null && !cancelled.has(item.id)) pending = item
        else onUnscored(item.id)
        schedule()
        return
      }
      if (!res.ok) throw new Error(`${url} failed: ${res.status}`)
      item.onScore(await res.json())
    } catch (err) {
      console.error(err)
      if (gen === generation) onUnscored(item.id)
    }
  }

  // The drawing `id` is no longer on the canvas: it isn't sent if it's still waiting, though its
  // stroke still counts. One already on its way gets its score all the same.
  function cancel(id) {
    if (pending?.id === id) {
      pending = null
      onUnscored(id)
    } else if (inFlight.has(id)) {
      cancelled.add(id)
    }
  }

  return {
    // Queues the drawing `id` (`image`: a promise of its PNG data URL) to be scored, with any extra
    // request `headers` (or a promise of them). `onScore` gets the worker's reply.
    submit(id, { image, headers = {}, onScore }) {
      carried++
      if (pending !== null) onUnscored(pending.id)
      pending = { id, image, headers, onScore }
      schedule()
    },
    // For a drawing undone.
    cancel,
    // The canvas was wiped: whatever's waiting is dropped, though its strokes still count.
    cancelPending() {
      if (pending !== null) cancel(pending.id)
    },
    // Starts over, for a new word or a fresh drawing: nothing waiting, nothing carried, and replies to
    // drawings already sent are dropped.
    reset() {
      generation++
      pending = null
      carried = 0
      cancelled.clear()
    },
  }
}
