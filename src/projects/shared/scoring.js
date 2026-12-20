import PUBLIC_KEYS from '../../../public-keys.json'

// Sending drawings to the worker to be scored, shared by the Just For Fun drawing games.
//
// Every score costs a call to Jev, so the worker only takes drawings from a session that passed a
// Turnstile check, only so many a second from each, and only so many in all (see worker/index.js).
// The page keeps under the per-second limit itself: drawings go out at most one every MIN_GAP_MS,
// and one still waiting when a newer one comes along is skipped, so the score that comes back is
// always for the latest drawing. Once a session's used up all its calls, scoring stops.

// The worker allows 50 drawings per 10 seconds per session (wrangler.jsonc); this spacing stays a
// little under 5 a second, so clocks drifting apart doesn't trip the limit.
const MIN_GAP_MS = 220
// How long to hold off after the worker turns a drawing away for being over the limit anyway.
const RETRY_MS = 1000

// Turnstile's site key (public, see public-keys.json). Locally, Cloudflare's test key, which always
// passes, stands in for it, to go with the test secret key in .dev.vars (see README).
const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
const SITE_KEY = LOCAL ? '1x00000000000000000000AA' : PUBLIC_KEYS.turnstileSiteKey
// Turnstile's own retrying is off, so each check gets this many goes, this far apart, here.
const TURNSTILE_TRIES = 3
const TURNSTILE_RETRY_MS = 2000

// The local dev server has no worker behind /api: it 404s, and GETs come back as the app's own page.
const noDevWorker = res => import.meta.env.DEV && (res.status === 404 || res.headers.get('Content-Type')?.startsWith('text/html'))

// Why scoring can stop for good, until the page is loaded again.
const NOT_HUMAN = "Couldn't check you're human, so drawings can't be scored. Refresh the page to try again."
const NO_COOKIES = "Drawings can't be scored without cookies. Allow them for this site, then refresh the page."
const USED_UP = "That's enough drawing for today, please come back tomorrow to draw more things!"

// A failure that may not happen again, such as the network dropping out: the next drawing tries again.
class PassingError extends Error {}

// Resolves once the page has a session (in a cookie only the worker reads), from an earlier visit or
// a Turnstile check now. Shared by everything on the page. A check that fails for a passing reason
// sets it back to null, so the next drawing starts another; once scoring's stopped it stays rejected.
let ready = null
let hasSession = false
// The check under way, so leaving the page can call it off.
let checking = null
// The message saying why scoring's stopped (see stop()), or null while it hasn't.
let stopped = null
// Sessions got since a drawing last got through to the worker with one. The worker still not seeing
// one straight after getting it means the browser isn't keeping the cookie, so it stops there rather
// than checking over and over.
let renewals = 0
const MAX_RENEWALS = 2

// Also shows why scoring's stopped, if it has, for a game just opened.
export function session() {
  if (stopped !== null) showMessage(stopped)
  ready ??= startSession(false)
  return ready
}

// The game's page is going: a check under way is called off (the next drawing or visit starts
// another), and the box at the bottom of the page goes with it.
export function leaveScoring() {
  if (checking !== null) {
    checking.abort()
    checking = null
    ready = null
  }
  document.getElementById('turnstile-overlay')?.remove()
}

// Gets a new session after the worker said the one `stale` (from session()) was missing or expired.
// Several drawings finding out at once only start one check.
function renewSession(stale) {
  if (ready === stale && stopped === null) {
    hasSession = false
    if (renewals >= MAX_RENEWALS) {
      stop(NO_COOKIES)
    } else {
      renewals++
      ready = startSession(true)
    }
  }
  return ready
}

// Stops scoring for good, saying why.
function stop(message) {
  stopped = message
  hasSession = false
  checking?.abort()
  checking = null
  ready = Promise.reject(new Error(message))
  ready.catch(() => {})
  showMessage(message)
}

function startSession(known) {
  const controller = new AbortController()
  checking = controller
  const attempt = getSession(known, controller.signal).then(
    () => {
      if (stopped === null) hasSession = true
    },
    err => {
      if (ready === attempt) {
        if (err instanceof PassingError) ready = null
        else stop(NOT_HUMAN)
      }
      throw err
    },
  ).finally(() => {
    if (checking === controller) checking = null
  })
  return attempt
}

async function request(url, init) {
  try {
    return await fetch(url, init)
  } catch (err) {
    throw new PassingError(`${url} failed: ${err.message}`, { cause: err })
  }
}

async function getSession(known, signal) {
  // Skips asking whether there's already one when the worker's just said there isn't.
  if (!known) {
    const res = await request('/api/session', { signal })
    if (noDevWorker(res) || (res.ok && (await res.json().catch(() => null))?.session)) return
  }
  const token = await turnstileToken(signal)
  const res = await request('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
    signal,
  })
  // Only a 403 means the token didn't pass; anything else may be the worker having a bad moment.
  if (res.status === 403) throw new Error('session refused')
  if (!res.ok) throw new PassingError(`session failed: ${res.status}`)
}

let turnstileScript = null

function loadTurnstile() {
  turnstileScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    script.onload = resolve
    script.onerror = () => {
      // Tried again next time: the network may just have dropped out.
      script.remove()
      turnstileScript = null
      reject(new PassingError('Turnstile failed to load'))
    }
    document.head.append(script)
  })
  return turnstileScript
}

// The box at the bottom of the page that Turnstile shows its checkbox in, only if it needs one
// (managed mode), and that says so if scoring stops.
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

async function turnstileToken(signal) {
  await loadTurnstile()
  if (signal.aborted) throw new PassingError('Turnstile check called off')
  const slot = document.createElement('div')
  overlay().append(slot)
  return new Promise((resolve, reject) => {
    let widget = null
    let retry = null
    let failures = 0
    function done() {
      clearTimeout(retry)
      signal.removeEventListener('abort', abort)
      if (widget !== null) window.turnstile.remove(widget)
      slot.remove()
    }
    function abort() {
      done()
      reject(new PassingError('Turnstile check called off'))
    }
    signal.addEventListener('abort', abort)
    try {
      widget = window.turnstile.render(slot, {
        sitekey: SITE_KEY,
        appearance: 'interaction-only',
        retry: 'never',
        callback: token => {
          done()
          resolve(token)
        },
        'error-callback': code => {
          if (++failures >= TURNSTILE_TRIES) {
            done()
            reject(new Error(`Turnstile error ${code}`))
          } else {
            retry = setTimeout(() => window.turnstile.reset(widget), TURNSTILE_RETRY_MS)
          }
          // Handled here, so Turnstile doesn't log it too.
          return true
        },
      }) ?? null
      if (widget === null) throw new Error('Turnstile failed to render')
    } catch (err) {
      done()
      reject(err)
    }
  })
}

function showMessage(text) {
  const box = overlay()
  box.replaceChildren()
  const message = document.createElement('p')
  message.textContent = text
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
  // Ids on their way (each to a token for that send), and those of them cancelled since, so a refused
  // one isn't sent again.
  const inFlight = new Map()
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
    const sending = {}
    inFlight.set(item.id, sending)
    send(item, strokes, generation).finally(() => {
      // A refused drawing can be on its way again by now, under the same id.
      if (inFlight.get(item.id) !== sending) return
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
      if (res.status !== 401) renewals = 0
      if (gen !== generation) return
      // The session's used up all its calls: nothing more can be scored.
      if (res.status === 429 && (await res.json().catch(() => null))?.limit === 'daily') {
        if (stopped === null) stop(USED_UP)
        onUnscored(item.id)
        schedule()
        return
      }
      // Turned away without being counted (a 503 is the worker failing to count the call): the
      // strokes go with the next drawing, which is this one again unless a newer one is already
      // waiting.
      if (res.status === 401 || res.status === 429 || res.status === 503) {
        carried += strokes
        if (res.status === 503) console.error(`${url} failed: 503, trying again`)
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
