import { createPortal } from 'react-dom'
import { useEffect, useMemo, useRef, useState } from 'react'
import DrawingCanvas from '../shared/DrawingCanvas.jsx'
import ScoreGraph from '../shared/ScoreGraph.jsx'
import { HEIGHT as SHARE_HEIGHT, WIDTH as SHARE_WIDTH, shareGif } from './share.js'
import { CANVAS_SIZE, useFixedPageWidth } from '../shared/drawing.js'
import { createScoringQueue, leaveScoring, session } from '../shared/scoring.js'
import eraserUrl from '../shared/assets/eraser.svg'
import pencilUrl from '../shared/assets/pencil.svg'
import undoUrl from './assets/undo.svg'
import binUrl from './assets/bin.svg'
import titleUrl from './assets/DTT_Title.svg'
import helpSvgRaw from './assets/help.svg?raw'
import Gauge, { GAUGE_ASPECT, WIGGLE_THRESHOLD } from './Gauge.jsx'

// Canvas plus the page padding.
const PAGE_WIDTH = CANVAS_SIZE + 32
// Set once How to play has been closed, so it only opens by itself on the first visit.
const SEEN_HELP = 'drawTheThing.seenHowToPlay'

// The handwritten font Rate That Hog uses, loaded in index.css.
const FONT = '"Delicious Handrawn"'

// Height over width of DTT_Title.svg's viewBox.
const TITLE_RATIO = 174.9 / 884.2
// Roughly the height of the page besides the title and gauge in the wide layout (padding, gaps,
// word lines, toolbar, canvas and buttons), so the title only grows into spare height.
const BELOW_TITLE = 840

// help.svg is inlined rather than shown as an <img>, since an image can't use the page's web font
// and its text would fall back to a serif one. Illustrator names that font
// 'DeliciousHandrawn-Regular', so it's pointed at the one index.css loads. Its classes (.st0…) and
// ids are global once inlined and clash with other Illustrator exports (guage.svg has an
// XMLID_331_ too), so they get a prefix.
const HELP_SVG = helpSvgRaw
  .replace(/<\?xml[^>]*>|<!--[\s\S]*?-->/g, '')
  .replace(/'DeliciousHandrawn-Regular'/g, `${FONT}, cursive`)
  .replace(/\.st(\d+)/g, '.help-st$1')
  .replace(/class="([^"]*)"/g, (_, names) => `class="${names.replace(/\bst(\d+)/g, 'help-st$1')}"`)
  .replace(/id="([^"]*)"/g, 'id="help-$1"')
  .replace(/url\(#([^)]*)\)/g, 'url(#help-$1)')
  .replace(/<svg /, '<svg role="img" aria-label="How to play" class="block size-full" ')
// Width over height of help.svg's viewBox.
const HELP_RATIO = 772.3 / 1218.8

// Only ever called from event handlers and async replies; React's purity lint can't tell that
// apart from a call during render.
const now = () => Date.now()

function formatScore(score) {
  return `${score > 0 ? '+' : ''}${score.toFixed(2)}`
}

// The worker picks the word and only hands back an encrypted token for it, plus its category. Even
// the word's length stays hidden until a score is close enough.

// Today's word (the same for everyone, changing over at midnight New Zealand time), with its date,
// when the next one comes up (`nextAt`) and when it's too late to record a result for it (`lateAt`).
async function fetchDaily() {
  const res = await fetch('/api/draw-the-thing/daily', { method: 'POST' })
  if (!res.ok) {
    if (noDevWorker(res)) return devDaily()
    throw new Error(`daily failed: ${res.status}`)
  }
  return await res.json()
}

// A random bonus word, for once today's is done.
async function fetchWord() {
  const res = await fetch('/api/draw-the-thing/new-word', { method: 'POST' })
  if (!res.ok) {
    if (noDevWorker(res)) return { token: DEV_WORD.token, category: DEV_WORD.category }
    throw new Error(`new-word failed: ${res.status}`)
  }
  return await res.json()
}

// Placeholder word for the local dev server, which has no worker behind /api and 404s.
const DEV_WORD = { token: 'dev-placeholder', category: 'household object', word: 'toothbrush' }
// (GETs come back as the app's own page instead.)
const noDevWorker = res => import.meta.env.DEV && (res.status === 404 || res.headers.get('Content-Type')?.startsWith('text/html'))

// Each score comes back with the word blanked out to match it; higher scores show more letters, and
// the player wins when there are no blanks left.
function blanks(pattern) {
  return pattern.split('_').length - 1
}

// Records a solved daily word's drawing (its replay), with the proof of solving it that came with
// the winning score. The worker times the attempt and counts its brush strokes itself, from the
// strokes sent to it for scoring. Gets back everyone's results for the day, `recorded`: the { seconds,
// strokes } it recorded, and `share`: the id that links friends to this drawing. `seconds` and
// `strokes` here only stand in for the worker's on the dev server.
async function submitResult(proof, seconds, strokes, replay) {
  const res = await fetch('/api/draw-the-thing/result', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ proof, replay }),
  })
  if (!res.ok) {
    if (noDevWorker(res)) return { ...devStats(seconds, strokes), recorded: { seconds, strokes }, share: DEV_SHARE }
    throw new Error(`result failed: ${res.status}`)
  }
  return await res.json()
}

// Records a solved bonus word's drawing (its replay), time and brush strokes, with the proof of
// solving it that came with the winning score. Gets back { share }: the id that links friends to it.
async function submitBonus(proof, seconds, strokes, replay) {
  const res = await fetch('/api/draw-the-thing/bonus-result', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ proof, seconds, strokes, replay }),
  })
  if (!res.ok) {
    if (noDevWorker(res)) return { share: DEV_BONUS }
    throw new Error(`bonus-result failed: ${res.status}`)
  }
  return await res.json()
}

// The drawing a friend shared: { day, seconds, strokes, locked, past, mine, replay }. The drawing
// itself (`replay`) only comes with proof of having solved the same day's word; `devSolved` stands
// in for that on the dev server. A bonus word's drawing comes with `bonus` and its `word` instead,
// and is never locked.
async function fetchFriend(share, proof, devSolved) {
  const res = await fetch('/api/draw-the-thing/friend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ share, proof }),
  })
  if (noDevWorker(res)) return devFriend(share, devSolved)
  if (!res.ok) throw new Error(`friend failed: ${res.status}`)
  return await res.json()
}

// A drawing's replay is its strokes in order, with 'u' for each undo and 'c' for each clear. Strokes
// are packed small for sending: { m: 1 to draw or 0 to erase, c: colour, w: width, p: [x, y, ...] }.
const round1 = n => Math.round(n * 10) / 10

function packPath(path) {
  return { m: path.drawMode ? 1 : 0, c: path.strokeColor, w: path.strokeWidth, p: path.paths.flatMap(({ x, y }) => [round1(x), round1(y)]) }
}

function unpackPath(op) {
  const paths = []
  for (let i = 0; i + 1 < op.p.length; i += 2) paths.push({ x: op.p[i], y: op.p[i + 1] })
  return { drawMode: op.m === 1, strokeColor: op.c, strokeWidth: op.w, paths }
}

// The strokes on the canvas after each step of a replay. Each stroke is the same object in every
// list it's in, and the lists only ever grow or shrink at the end.
function replayStates(replay) {
  let paths = []
  return replay.map(op => {
    if (op === 'u') paths = paths.slice(0, -1)
    else if (op === 'c') paths = []
    else paths = [...paths, unpackPath(op)]
    return paths
  })
}

// Dev: the share id for the player's own result, and links to try a friend's ('dev-friend',
// 'dev-past' for one from an earlier day, or 'dev-bonus' for a bonus word's). The page's dev L
// button opens the first and B the last.
const DEV_SHARE = 'dev-mine'
const DEV_FRIEND = 'dev-friend'
const DEV_BONUS = 'dev-bonus'

function devFriend(share, solved) {
  const line = (x1, y1, x2, y2) => ({
    m: 1, c: '#000000', w: 4,
    p: Array.from({ length: 12 }, (_, i) => [x1 + ((x2 - x1) * i) / 11, y1 + ((y2 - y1) * i) / 11]).flat(),
  })
  // A house, with one stroke undone.
  const replay = [
    line(110, 400, 400, 400), line(110, 400, 110, 250), line(400, 400, 400, 250), line(110, 250, 255, 120),
    line(255, 120, 400, 250), line(150, 150, 350, 350), 'u', line(225, 400, 225, 320), line(225, 320, 285, 320),
    line(285, 320, 285, 400),
  ]
  if (share === DEV_BONUS) return { bonus: true, word: DEV_WORD.word, seconds: 95, strokes: 9, past: false, mine: false, locked: false, replay }
  return { day: '', seconds: 95, strokes: 9, past: share === 'dev-past', mine: share === DEV_SHARE, locked: !solved, replay: solved ? replay : null }
}

// Everyone's results for `day`: { seconds, strokes }, each a list of [value, players] pairs.
async function fetchStats(day, seconds, strokes) {
  const res = await fetch(`/api/draw-the-thing/stats?day=${day}`)
  if (noDevWorker(res)) return devStats(seconds, strokes)
  if (!res.ok) {
    throw new Error(`stats failed: ${res.status}`)
  }
  return await res.json()
}

// Dev: the placeholder word as today's, changing over at local midnight.
function devDaily() {
  const now = new Date()
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-')
  const nextAt = new Date(now).setHours(24, 0, 0, 0)
  return { token: DEV_WORD.token, category: DEV_WORD.category, day, nextAt, lateAt: new Date(nextAt).setHours(24, 0, 0, 0) }
}

// Dev: made-up results of everyone else, plus the player's own. `kind` picks how many: 'crowd'
// (200, a handful past the caps), 'few' (5, one past the caps) or 'solo' (just the player).
// The popup's dev buttons switch between them.
const DEV_STATS_KINDS = ['crowd', 'few', 'solo']

function devStats(seconds, strokes, kind = 'crowd') {
  const tally = (values, own) => {
    const counts = new Map([[own, 1]])
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
    return [...counts]
  }
  const others = { crowd: 200, few: 4, solo: 0 }[kind]
  const crowd = Array.from({ length: others }, () => Math.random() ** 3)
  // Mostly a few minutes and a few dozen strokes, with a long tail where only the slowest few
  // percent pass the 10 minute cap.
  const time = crowd.map(r => Math.round(20 + r * 700))
  const brush = crowd.map(r => 1 + Math.round(r * 120))
  // Ones that took ages, past both caps.
  const outliers = { crowd: 3, few: 1, solo: 0 }[kind]
  for (let i = 0; i < outliers; i++) {
    time.push(1500)
    brush.push(1300)
  }
  return { seconds: tally(time, seconds), strokes: tally(brush, strokes) }
}

// The daily attempt is saved after every change, so a refresh carries on where it was: same word
// token, drawing, graph, timer and brush strokes. Cleared by the next day's word.
const DAILY_KEY = 'drawTheThing.daily'
const BONUS_LIMIT = 10

function readSaved() {
  try {
    return JSON.parse(localStorage.getItem(DAILY_KEY))
  } catch {
    return null
  }
}

function writeSaved(data) {
  try {
    localStorage.setItem(DAILY_KEY, JSON.stringify(data))
  } catch {
    // Most likely out of room: the replay frames are the bulk of it, so save without them.
    try {
      localStorage.setItem(DAILY_KEY, JSON.stringify({ ...data, frames: null }))
    } catch {
      // Without storage a refresh starts the day over.
    }
  }
}


function DrawTheThing() {
  const canvasRef = useRef(null)
  const graphArea = useRef(null)
  const graphHeight = useHeight(graphArea)
  const nextId = useRef(0)
  // The submission id for each stroke currently on the canvas (mirrors the canvas undo stack), so
  // undoing a stroke can reuse the score from before it instead of resubmitting.
  const strokes = useRef([])
  // Submissions that will never get a score: skipped for a newer drawing, cancelled, or failed.
  // They're taken off the graph, and undo falls back past them.
  const unscored = useRef(new Set())
  // Made on first use, from event handlers (see scoringQueue).
  const queueRef = useRef(null)
  // A promise of the canvas image after every stroke, undo and clear (null for blank), in order,
  // for the shareable replay.
  const frames = useRef([])
  // Every graph point is a submission id; scores arrive for them out of order.
  const [graph, setGraph] = useState([])
  const [scores, setScores] = useState({})
  // Brush strokes drawn for this word until it's guessed, for the win message and sharing. The ref
  // holds the same count for code that runs after an await.
  const [strokeCount, setStrokeCount] = useState(0)
  const strokeTotal = useRef(0)
  // When the first brush stroke for this word went down and when it was guessed (null
  // before each), and how long it took, in milliseconds.
  const startTime = useRef(null)
  const endTime = useRef(null)
  const [duration, setDuration] = useState(0)
  // 'daily' for today's word, 'bonus' for the extra words once it's done.
  const [mode, setMode] = useState('daily')
  // Today's { day, nextAt, lateAt } once loaded.
  const [today, setToday] = useState(null)
  // Asking whether to move on to the new daily word, once midnight's passed with today's unsolved,
  // and whether the player chose to keep going with this one instead.
  const [rolloverOpen, setRolloverOpen] = useState(false)
  const keptGoing = useRef(false)
  // Bonus words started today, up to BONUS_LIMIT.
  const [bonusUsed, setBonusUsed] = useState(0)
  const [capOpen, setCapOpen] = useState(false)
  // The proof of solving today's word that came with the winning score, and whether the result
  // has been recorded with it.
  const proof = useRef(null)
  const submitted = useRef(false)
  // Everyone's results for today's word, once solved, and the id for linking friends to this drawing.
  const [stats, setStats] = useState(null)
  const [shareId, setShareId] = useState(null)
  // Whether recording the result (or failing that, fetching everyone's) has finished, either way.
  const [resultSettled, setResultSettled] = useState(false)
  // The same for the current bonus word: its share id once recorded, and whether that's finished.
  const [bonusShare, setBonusShare] = useState({ id: null, settled: false })
  // The drawing as a replay (see packPath), recorded for sharing.
  const ops = useRef([])
  // The share id from a friend's link, and what's come back for it (see fetchFriend). The teaser
  // shows their time and brush strokes while their drawing's still hidden.
  const [friendShare] = useState(() => new URLSearchParams(location.search).get('friend'))
  const [friend, setFriend] = useState(null)
  const [teaserOpen, setTeaserOpen] = useState(false)
  // A friend's bonus drawing from the link, shown straight away in a popup of its own.
  const [bonusFriend, setBonusFriend] = useState(null)
  const [bonusFriendOpen, setBonusFriendOpen] = useState(false)
  // Bumped for changes to the daily attempt that live only in refs or the canvas, so they get saved.
  const [saveTick, setSaveTick] = useState(0)
  const saveSeq = useRef(0)
  const started = useRef(false)
  const [erasing, setErasing] = useState(false)
  // Promise of the current word's { token, category, pattern }, so strokes made while it loads wait for it.
  // Replies that land after a new word was picked are ignored.
  const word = useRef(null)
  const [category, setCategory] = useState(null)
  // The blanked-out word with the most letters showing so far, or null until a score has been high
  // enough for the worker to give away its length.
  const [pattern, setPattern] = useState(null)
  const [confirmingClear, setConfirmingClear] = useState(false)
  // How to play shows by itself on the first visit only; the (?) button brings it back.
  const [helpOpen, setHelpOpen] = useState(() => {
    try {
      return localStorage.getItem(SEEN_HELP) === null
    } catch {
      return true
    }
  })
  const [sharing, setSharing] = useState(false)
  const [graphOpen, setGraphOpen] = useState(false)
  const screen = useRef(null)
  const content = useRef(null)
  // Phones lay the page out at a fixed width (useFixedPageWidth). Either way, a page too tall for the
  // screen is shrunk to fit rather than scrolled.
  const desktop = useMediaQuery('(hover: hover) and (pointer: fine)')
  const fit = useFitHeight(screen, content)

  useFixedPageWidth(PAGE_WIDTH)

  // A bonus word.
  function pickWord() {
    const next = fetchWord()
    word.current = next
    next.then(({ category }) => {
      if (word.current !== next) return
      setCategory(category)
    }, err => console.error(err))
  }

  // Puts the saved daily attempt back: the drawing stroke by stroke (so each can still be undone),
  // the graph, the clock and the brush strokes.
  function restore(saved, day) {
    const savedScores = saved.scores ?? {}
    setScores(savedScores)
    // Scores still pending at the refresh are never coming.
    setGraph((saved.graph ?? []).filter(id => id in savedScores))
    setPattern(saved.pattern ?? null)
    strokeTotal.current = saved.strokeCount ?? 0
    setStrokeCount(strokeTotal.current)
    startTime.current = saved.startTime ?? null
    endTime.current = saved.endTime ?? null
    const ms = endTime.current !== null && startTime.current !== null ? endTime.current - startTime.current : 0
    setDuration(ms)
    strokes.current = saved.strokes ?? []
    for (const id of strokes.current) if (!(id in savedScores)) unscored.current.add(id)
    nextId.current = saved.nextId ?? 0
    frames.current = (saved.frames ?? []).map(frame => Promise.resolve(frame))
    for (const path of saved.paths ?? []) canvasRef.current.loadPaths([path])
    proof.current = saved.proof ?? null
    // A result recorded before drawings could be shared has no share id: sending it again gets
    // one (the worker keeps the result as it was).
    submitted.current = Boolean(saved.submitted && saved.share)
    // Those saves have no replay either, so the finished strokes stand in for it.
    ops.current = saved.ops ?? (saved.paths ?? []).map(packPath)
    setShareId(saved.share ?? null)
    setBonusUsed(saved.bonusUsed ?? 0)
    const solved = saved.pattern != null && blanks(saved.pattern) === 0
    if (solved) reportResult(day, Math.floor(ms / 1000), strokeTotal.current)
    return solved
  }

  // Looks up the friend's drawing from the link, if there is one. Their time and brush strokes
  // come back either way; the drawing only once today's word is solved. Opening the page shows
  // the teaser until then, or straight away the share popup with both drawings side by side; a
  // win while the teaser's been seen brings their drawing into the popup that opens anyway. A bonus
  // word's drawing has nothing to compare with, so it just shows on opening the page.
  async function loadFriend(proofToken, solved, fromWin) {
    if (!friendShare) return
    try {
      const data = await fetchFriend(friendShare, proofToken, solved)
      if (data.bonus) {
        if (!fromWin) {
          setBonusFriend(data)
          setBonusFriendOpen(true)
        }
        return
      }
      if (data.mine) return
      setFriend(data)
      if (fromWin) return
      if (data.locked || data.past) setTeaserOpen(true)
      else setSharing(true)
    } catch (err) {
      console.error(err)
    }
  }

  // Saves the daily attempt after every change. Bonus words aren't saved.
  useEffect(() => {
    if (mode !== 'daily' || today === null) return
    const seq = ++saveSeq.current
    // Everything that could change during the awaits is taken now.
    const fixed = {
      day: today.day,
      pattern,
      strokeCount,
      startTime: startTime.current,
      endTime: endTime.current,
      graph,
      scores,
      strokes: [...strokes.current],
      nextId: nextId.current,
      proof: proof.current,
      submitted: submitted.current,
      share: shareId,
      ops: [...ops.current],
      bonusUsed,
    }
    const pending = [word.current, canvasRef.current.exportPaths(), Promise.all(frames.current)]
    Promise.all(pending).then(([{ token }, paths, shots]) => {
      if (seq === saveSeq.current) writeSaved({ ...fixed, token, paths, frames: shots })
    }, err => console.error(err))
  }, [mode, today, pattern, strokeCount, graph, scores, shareId, bonusUsed, saveTick])

  function scoringQueue() {
    queueRef.current ??= createScoringQueue({
      url: '/api/draw-the-thing',
      onUnscored: id => {
        unscored.current.add(id)
        setGraph(g => g.filter(point => point !== id))
      },
    })
    return queueRef.current
  }

  // Every stroke is submitted as soon as it's drawn, though one drawn while the last is still waiting
  // to go replaces it (see createScoringQueue).
  function handleStroke(path) {
    const id = nextId.current++
    const current = word.current
    strokes.current.push(id)
    ops.current.push(packPath(path))
    setGraph(g => [...g, id])
    if (!won) {
      strokeTotal.current++
      setStrokeCount(strokeTotal.current)
      startTime.current ??= Date.now()
    }
    setSaveTick(t => t + 1)
    const image = canvasRef.current.exportImage('png', { width: CANVAS_SIZE, height: CANVAS_SIZE })
    frames.current.push(image)
    scoringQueue().submit(id, {
      image,
      headers: current.then(({ token }) => ({ 'X-Word-Token': token })),
      onScore: res => {
        if (word.current !== current) return
        setScores(s => ({ ...s, [id]: res.score }))
        // Once the length shows it stays, even if later scores drop back below the threshold.
        if (res.pattern !== null) setPattern(p => (p === null || blanks(res.pattern) < blanks(p) ? res.pattern : p))
        if (res.pattern !== null && blanks(res.pattern) === 0) finish(res.proof)
      },
    })
  }

  // The word's been guessed: the clock stops, the share popup opens, and the result is recorded.
  function finish(proofToken) {
    if (endTime.current !== null) return
    endTime.current = now()
    const ms = startTime.current === null ? 0 : endTime.current - startTime.current
    setDuration(ms)
    setSharing(true)
    if (mode !== 'daily') {
      reportBonus(proofToken ?? null, Math.floor(ms / 1000), strokeTotal.current)
      return
    }
    proof.current = proofToken ?? null
    setSaveTick(t => t + 1)
    reportResult(today.day, Math.floor(ms / 1000), strokeTotal.current)
    loadFriend(proof.current, true, true)
  }

  // Records the solved daily word's result if it hasn't been yet, and shows everyone's. Either way
  // it settles, which lets the Share button go (with a link to the game if there's no share id).
  async function reportResult(day, seconds, strokeCount) {
    try {
      // Dev has no proof to record with, but stands in for the reply all the same.
      if ((proof.current || import.meta.env.DEV) && !submitted.current) {
        const result = await submitResult(proof.current, seconds, strokeCount, ops.current)
        // The worker's own time and brush strokes are the ones on the charts, so they replace the
        // page's (which can be a second or so out). The start time moves to match, so a refresh
        // works out the same time again.
        if (endTime.current !== null) startTime.current = endTime.current - result.recorded.seconds * 1000
        setDuration(result.recorded.seconds * 1000)
        strokeTotal.current = result.recorded.strokes
        setStrokeCount(result.recorded.strokes)
        setStats(result)
        setShareId(result.share)
        submitted.current = true
        setSaveTick(t => t + 1)
        setResultSettled(true)
        return
      }
    } catch (err) {
      console.error(err)
    }
    try {
      setStats(await fetchStats(day, seconds, strokeCount))
    } catch (err) {
      console.error(err)
    } finally {
      setResultSettled(true)
    }
  }

  // Records the solved bonus word for sharing. Either way it settles, which lets the Share button
  // go (with a link to the game if there's no share id). Moving on to another bonus word in the
  // meantime drops the reply.
  async function reportBonus(proofToken, seconds, strokeCount) {
    const current = word.current
    let id = null
    try {
      // Dev has no proof to record with, but stands in for the reply all the same.
      if (proofToken || import.meta.env.DEV) id = (await submitBonus(proofToken, seconds, strokeCount, [...ops.current])).share
    } catch (err) {
      console.error(err)
    }
    if (word.current === current) setBonusShare({ id, settled: true })
  }

  // Gets a session for scoring straight away, so the first stroke doesn't wait for the Turnstile
  // check (a failure shows its own message). Leaving the page drops anything still to be sent, and
  // calls off a check still under way, taking its box with it.
  useEffect(() => {
    session().catch(err => console.error(err))
    return () => {
      queueRef.current?.reset()
      leaveScoring()
    }
  }, [])

  // Today's word, carrying on from the saved attempt if there's one for today. Runs once.
  useEffect(() => {
    if (started.current) return
    started.current = true
    const next = fetchDaily().then(info => {
      const saved = readSaved()
      // (A save from back when giving up was possible, and it was given up on, starts over.)
      return saved?.day === info.day && !saved.gaveUp ? { ...info, token: saved.token, saved } : info
    })
    word.current = next
    next.then(({ category, day, nextAt, lateAt, saved }) => {
      if (word.current !== next) return
      setCategory(category)
      setToday({ day, nextAt, lateAt })
      const solved = saved ? restore(saved, day) : false
      loadFriend(solved ? saved.proof : null, solved, false)
    }, err => console.error(err))
  })

  // Dev only: adds a graph point with a fake Jev score after a random delay, so replies can land out of order.
  function addFakeScore() {
    const id = nextId.current++
    setGraph(g => [...g, id])
    const score = Math.random() * 2 - 1
    setTimeout(() => setScores(s => ({ ...s, [id]: score })), 200 + Math.random() * 1000)
  }

  // Dev only: like addFakeScore, but within WIGGLE_THRESHOLD of the gauge's current score (0 before
  // there is one), so the arrow wiggles.
  function addSmallFakeScore() {
    const id = nextId.current++
    setGraph(g => [...g, id])
    const score = Math.max(-1, Math.min(1, (latest ?? 0) + (Math.random() * 2 - 1) * WIGGLE_THRESHOLD))
    setTimeout(() => setScores(s => ({ ...s, [id]: score })), 200 + Math.random() * 300)
  }

  // Repeats the score from before the last stroke on the graph (or its pending reply) rather than
  // resubmitting the drawing, going back past strokes that were never scored.
  function undo() {
    if (won || strokes.current.length === 0) return
    canvasRef.current.undo()
    scoringQueue().cancel(strokes.current.pop())
    const previous = strokes.current.findLast(id => !unscored.current.has(id))
    if (previous !== undefined) setGraph(g => [...g, previous])
    frames.current.push(snapshot())
    ops.current.push('u')
    setSaveTick(t => t + 1)
  }

  // The canvas image once the change just made has been drawn.
  function snapshot() {
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      .then(() => canvasRef.current.exportImage('png', { width: CANVAS_SIZE, height: CANVAS_SIZE }))
  }

  // Wipes the drawing but keeps the graph.
  function clear() {
    canvasRef.current.resetCanvas()
    scoringQueue().cancelPending()
    strokes.current = []
    frames.current.push(Promise.resolve(null))
    ops.current.push('c')
    setSaveTick(t => t + 1)
  }

  // Moves on to another bonus word, up to BONUS_LIMIT a day.
  function bonusWord() {
    // Past midnight (with the page asleep through it, say), the new daily word comes first.
    if (now() >= today.nextAt) {
      location.reload()
      return
    }
    if (bonusUsed >= BONUS_LIMIT) {
      setCapOpen(true)
      return
    }
    const used = bonusUsed + 1
    setBonusUsed(used)
    // The daily save stops while on bonus words, so the count is saved here, and any daily save
    // still in flight is dropped so it can't write the old count back.
    saveSeq.current++
    const saved = readSaved()
    if (saved) writeSaved({ ...saved, bonusUsed: used })
    setMode('bonus')
    scoringQueue().reset()
    unscored.current.clear()
    pickWord()
    setCategory(null)
    setPattern(null)
    clear()
    frames.current = []
    ops.current = []
    setGraph([])
    setScores({})
    strokeTotal.current = 0
    setStrokeCount(0)
    startTime.current = null
    endTime.current = null
    setDuration(0)
    proof.current = null
    setBonusShare({ id: null, settled: false })
  }

  // Dev only: fills in a word as if it had been guessed, to get straight to the win. The worker
  // never gives the real word away, so it's always the placeholder.
  function fakeWin() {
    setPattern(DEV_WORD.word)
    finish(null)
  }

  const won = pattern !== null && blanks(pattern) === 0

  // At midnight the page moves on to the next daily word, once today's is solved, and on bonus
  // words too (a bonus word part way through is lost). A daily word solved after midnight
  // stays up instead, so its result can be recorded and shared; the next visit gets the new word.
  // One still unsolved at midnight asks whether to move on or keep going, as it can still be
  // recorded until the midnight after (`lateAt`), when the page moves on regardless. Timers don't
  // fire reliably while a laptop sleeps or a phone has the page in the background, so it checks
  // again whenever the page comes back into view.
  useEffect(() => {
    if (today === null) return
    const unsolvedDaily = mode === 'daily' && !won
    // Fixed now rather than at each check, so a daily word solved after midnight stays up.
    const moveOnAtMidnight = mode !== 'daily' || (won && now() < today.nextAt)
    function check() {
      const t = now()
      if (unsolvedDaily) {
        if (t >= today.lateAt) location.reload()
        else if (t >= today.nextAt && !keptGoing.current) setRolloverOpen(true)
      } else if (moveOnAtMidnight && t >= today.nextAt) {
        location.reload()
      }
    }
    check()
    const timers = [today.nextAt, ...(unsolvedDaily ? [today.lateAt] : [])]
      .filter(at => at > now())
      .map(at => setTimeout(check, at - now()))
    const onVisible = () => document.visibilityState === 'visible' && check()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      timers.forEach(clearTimeout)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [today, mode, won])

  function setEraser(on) {
    canvasRef.current.eraseMode(on)
    setErasing(on)
  }

  const points = graph.map(id => scores[id])
  // Latest response in submission order; a slow reply to an older submission never replaces a newer one.
  const latestId = graph.findLast(id => scores[id] !== undefined)
  const latest = latestId === undefined ? undefined : scores[latestId]

  const graphView = graphHeight > 0 && (
    <ScoreGraph
      points={points}
      width={CANVAS_SIZE}
      height={graphHeight}
      levels={GRAPH_LEVELS}
      labels={level => GRAPH_LABELS[level]}
      padLeft={56}
      fontSize={20}
      fontFamily={FONT}
      gradient={GRAPH_GRADIENT}
      sketchy
      className="absolute inset-0"
    />
  )

  return (
    // Exactly screen height, with the page shrunk to fit inside it, so there is never anything to
    // scroll. touch-pan blocks pinch zoom where browsers ignore user-scalable=no (iOS Safari).
    <div ref={screen} className="h-dvh overflow-hidden touch-pan-x touch-pan-y bg-white text-black [color-scheme:light]" style={{ fontFamily: FONT }}>
      {/* At least screen height, so the graph can grow into what's left below the drawing. On a
          desktop screen too short for all of it, the whole page is scaled down to fit (the canvas
          maps the pointer through the transform); the negative margin takes back the space the
          unscaled layout still takes up, so there's nothing left to scroll. */}
      <div
        ref={content}
        className="min-h-full flex flex-col items-center gap-4 p-4 origin-top"
        style={fit.scale < 1 ? { transform: `scale(${fit.scale})`, marginBottom: -fit.height * (1 - fit.scale) } : undefined}
      >
        {/* As wide as the canvas, or when the graph sits beside it, growing toward the width of both
            for as long as the window is tall enough to fit everything else below it. */}
        {/* Phones are short on room, so they go without the title. */}
        {desktop && <h1>
          <img
            src={titleUrl}
            alt="Draw The Thing"
            draggable={false}
            className="w-(--canvas) min-[1200px]:w-(--wide)"
            style={{
              '--canvas': `${CANVAS_SIZE}px`,
              // Grows into whatever height is spare, between the canvas width and the width of both.
              '--wide': `clamp(${CANVAS_SIZE}px, (100dvh - ${BELOW_TITLE + GAUGE_HEIGHT + 8}px) / ${TITLE_RATIO}, ${2 * CANVAS_SIZE + 24}px)`,
            }}
          />
        </h1>}
        {/* Fixed heights so nothing shifts the layout as these fill in. */}
        <div className="flex flex-col items-center gap-2">
          {/* Long categories wrap onto a second line rather than overflow the page. */}
          <p
            className="min-h-8 text-[32px] leading-none text-center text-balance max-w-(--canvas) min-[1200px]:max-w-(--both)"
            style={{ '--canvas': `${CANVAS_SIZE}px`, '--both': `${2 * CANVAS_SIZE + 24}px` }}
          >
            {category && `Category: ${category}`}
          </p>
          <AnswerSlots pattern={pattern} loaded={category !== null} />
          {/* Once the word's guessed, a link moves on to a bonus word. */}
          <p className="h-6 text-2xl leading-none">
            {won && (
              <>
                {`You got it in ${brushStrokes(strokeCount)}! `}
                <button type="button" className="underline cursor-pointer" onClick={bonusWord}>Bonus words</button>
              </>
            )}
          </p>
        </div>
        {/* The gauge sits right above the drawing, centred over the graph as well when that's
            beside it. */}
        <div className="flex-1 flex flex-col items-center gap-2">
          <Gauge
            score={latest}
            reading={latestId}
            width={CANVAS_SIZE}
            height={GAUGE_HEIGHT}
            label={latest === undefined ? 'No score yet' : `Score ${formatScore(latest)}`}
          />
          {/* The graph sits beside the drawing when the window is wide enough for both, level with
              the canvas, and otherwise below it, squashed into whatever height is left. */}
          <div className="flex-1 flex flex-col items-center gap-6 min-[1200px]:flex-row min-[1200px]:items-start min-[1200px]:justify-center">
            <div className="flex flex-col gap-2" style={{ width: CANVAS_SIZE }}>
              <div className="relative">
                {/* No drawing until the word has loaded (and any saved drawing is back), and once
                    it's guessed the drawing is final. */}
                <DrawingCanvas ref={canvasRef} erasing={erasing} readOnly={won || category === null} onStroke={handleStroke} />
                {won && (
                  <PressButton
                    className="absolute bottom-4 left-1/2 -translate-x-1/2 border-2 bg-white px-6 py-2 text-4xl shadow-[4px_4px_0_black]"
                    onClick={() => setSharing(true)}
                  >
                    Share
                  </PressButton>
                )}
              </div>
              <fieldset disabled={won} className="flex gap-2 disabled:opacity-40">
                <ToolButton label="Pencil" active={!erasing} onClick={() => setEraser(false)}>
                  <img src={pencilUrl} alt="" draggable={false} className="size-14 [@media(hover:hover)_and_(pointer:fine)]:size-7" />
                </ToolButton>
                <ToolButton label="Eraser" active={erasing} onClick={() => setEraser(true)}>
                  <img src={eraserUrl} alt="" draggable={false} className="size-14 [@media(hover:hover)_and_(pointer:fine)]:size-7" />
                </ToolButton>
                <ToolButton label="Undo" onClick={undo}>
                  <img src={undoUrl} alt="" draggable={false} className="size-14 [@media(hover:hover)_and_(pointer:fine)]:size-7" />
                </ToolButton>
                {import.meta.env.DEV && (
                  <PressButton className="border px-2 self-center text-2xl" title="Fake score" onClick={addFakeScore}>F</PressButton>
                )}
                {import.meta.env.DEV && (
                  <PressButton className="border px-2 self-center text-2xl" title="Fake small score change" onClick={addSmallFakeScore}>S</PressButton>
                )}
                {import.meta.env.DEV && (
                  <PressButton className="border px-2 self-center text-2xl" title="Fake win" onClick={fakeWin}>W</PressButton>
                )}
                {/* A link, so it still works once the toolbar's disabled by a win. */}
                {import.meta.env.DEV && (
                  <a className="border px-2 self-center text-2xl" title="Open a friend's link" href={`?friend=${DEV_FRIEND}`}>L</a>
                )}
                {import.meta.env.DEV && (
                  <a className="border px-2 self-center text-2xl" title="Open a friend's bonus link" href={`?friend=${DEV_BONUS}`}>B</a>
                )}
                <PressButton className={`${TOOL_BUTTON} ml-auto`} title="Clear" aria-label="Clear" onClick={() => setConfirmingClear(true)}>
                  <img src={binUrl} alt="" draggable={false} className="size-14 [@media(hover:hover)_and_(pointer:fine)]:size-7" />
                </PressButton>
              </fieldset>
            </div>
            {/* The graph is drawn to this area's height, and positioned absolutely so it can't
                stretch the area it's measured from. On a phone it lives in a drawer that slides
                out over the page from the right edge, hidden until its tab is tapped. */}
            {desktop ? (
              <div
                ref={graphArea}
                className="relative flex-1 min-h-64 min-[1200px]:flex-none min-[1200px]:h-(--size)"
                style={{ width: CANVAS_SIZE, maxHeight: CANVAS_SIZE, '--size': `${CANVAS_SIZE}px` }}
              >
                {graphView}
              </div>
            ) : (
              // Outside the page, so it sits against the real screen edge rather than the edge of the
              // page when that's been shrunk to fit.
              createPortal(
              <>
              {/* The open drawer is wider than the tab leaves room for, so tapping the graph or
                  anywhere around it closes it again. */}
              {graphOpen && <div className="fixed inset-0 z-10" onClick={() => setGraphOpen(false)} />}
              {/* Slides out from the left over the gauge and word, leaving the drawing in view. */}
              <div
                className={`fixed top-0 left-0 z-20 text-black [color-scheme:light] transition-transform duration-300 motion-reduce:transition-none ${graphOpen ? '' : '-translate-x-full'}`}
                style={{ fontFamily: FONT }}
              >
                <div className="border-2 border-t-0 border-l-0 bg-white p-3" onClick={() => setGraphOpen(false)}>
                  <div ref={graphArea} className="relative" style={{ width: CANVAS_SIZE, height: CANVAS_SIZE * 0.75 }}>
                    {graphView}
                  </div>
                </div>
                <button
                  type="button"
                  className="absolute top-24 left-full border-2 border-l-0 bg-white px-2 py-4 text-2xl [writing-mode:vertical-rl]"
                  aria-expanded={graphOpen}
                  onClick={() => setGraphOpen(o => !o)}
                >
                  {graphOpen ? 'Hide graph' : 'Graph'}
                </button>
              </div>
              </>,
                document.body,
              )
            )}
          </div>
        </div>
      </div>
      <PressButton
        className="fixed top-2 right-2 z-10 size-10 rounded-full border-2 bg-white text-2xl leading-none"
        title="How to play"
        aria-label="How to play"
        onClick={() => setHelpOpen(true)}
      >
        ?
      </PressButton>
      {/* A first visit from a friend's link sees the teaser (or their bonus drawing) first, then
          How to play. */}
      <HowToPlay
        open={helpOpen && !teaserOpen && !bonusFriendOpen}
        onClose={() => {
          setHelpOpen(false)
          try {
            localStorage.setItem(SEEN_HELP, '1')
          } catch {
            // Without storage it just shows again next visit.
          }
        }}
      />
      <ShareDialog
        open={sharing}
        word={pattern}
        strokeCount={strokeCount}
        duration={duration}
        daily={mode === 'daily'}
        stats={stats}
        shareId={mode === 'daily' ? shareId : bonusShare.id}
        resultSettled={mode === 'daily' ? resultSettled : bonusShare.settled}
        friend={mode === 'daily' && friend && !friend.locked && !friend.past ? friend : null}
        onDevStats={kind => setStats(devStats(Math.floor(duration / 1000), strokeCount, kind))}
        nextAt={today?.nextAt}
        frames={frames}
        canvasRef={canvasRef}
        onClose={() => setSharing(false)}
      />
      <FriendTeaser open={teaserOpen} friend={friend} onClose={() => setTeaserOpen(false)} />
      <BonusFriendDialog open={bonusFriendOpen} friend={bonusFriend} onClose={() => setBonusFriendOpen(false)} />
      <MessageDialog
        open={capOpen}
        message="You've drawn a lot of things today, come back tomorrow to draw some more"
        nextAt={today?.nextAt}
        onClose={() => setCapOpen(false)}
      />
      <ConfirmDialog
        open={confirmingClear}
        message="Clear the drawing?"
        confirmLabel="Clear"
        onConfirm={() => {
          setConfirmingClear(false)
          clear()
        }}
        onCancel={() => setConfirmingClear(false)}
      />
      {/* Keeping going is the safe choice, so it's the one Escape and the backdrop pick. */}
      <ConfirmDialog
        open={rolloverOpen}
        message="A new thing is up! Start today's, or keep going with this one?"
        confirmLabel="Start today's"
        cancelLabel="Keep going"
        onConfirm={() => location.reload()}
        onCancel={() => {
          keptGoing.current = true
          setRolloverOpen(false)
        }}
      />
    </div>
  )
}

// Whether the media `query` matches, kept up to date.
function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const list = window.matchMedia(query)
    const update = () => setMatches(list.matches)
    update()
    list.addEventListener('change', update)
    return () => list.removeEventListener('change', update)
  }, [query])
  return matches
}

// How far to scale `content` down for it to fit in the height of `screen` (never up), along with
// its unscaled height. Scaling doesn't change the layout size that's
// measured, so it can't feed back into itself.
function useFitHeight(screen, content) {
  const [fit, setFit] = useState({ scale: 1, height: 0 })
  useEffect(() => {
    function update() {
      const height = content.current.offsetHeight
      const scale = Math.min(1, screen.current.clientHeight / height)
      setFit(f => (f.scale === scale && f.height === height ? f : { scale, height }))
    }
    const observer = new ResizeObserver(update)
    observer.observe(screen.current)
    observer.observe(content.current)
    return () => observer.disconnect()
  }, [screen, content])
  return fit
}

// The height of the element in `ref`, kept up to date as it resizes.
function useHeight(ref) {
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height))
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [ref])
  return height
}

// Scores run from -1 (cold) to +1 (hot).
const GRAPH_LEVELS = [-1, -0.5, 0, 0.5, 1]
// Named like the gauge's marks.
const GRAPH_LABELS = { [-1]: 'ICY', [-0.5]: 'COLD', 0: 'MEH', 0.5: 'WARM', 1: 'HOT!' }
// guage.svg's gradient, cold to hot.
const GRAPH_GRADIENT = ['#0013FF', '#DBDBDB', '#FF0000']
const GAUGE_HEIGHT = CANVAS_SIZE * GAUGE_ASPECT

const isLetter = char => /\p{L}/u.test(char)

// The letter counts the way a crossword clue gives them: "(5)", or "(3,5)" for two words and
// "(1-5)" for a hyphenated one.
function lengthLabel(pattern) {
  const count = part => [...part].filter(char => char === '_' || isLetter(char)).length
  return `(${pattern.split(' ').map(word => word.split('-').map(count).join('-')).join(',')})`
}

// The answer as one slot per letter, empty until revealed, with spaces and hyphens as they are, and
// its length after it. Until the length is known, it's one fixed-length line and "(?)".
function AnswerSlots({ pattern, loaded }) {
  if (!loaded) return <div className="h-14" />
  if (pattern === null) {
    return (
      <div className="flex items-end gap-3 h-14 text-[45px] leading-none">
        <span className="w-72 h-full border-b-2" />
        <span>(?)</span>
      </div>
    )
  }
  // Sized in ems so that a long word shrinks to fit across the canvas rather than wrapping or
  // running off the screen. Widths are in ems of the 45px text: letter slots 0.8, spaces 0.53,
  // punctuation 0.71, the gap 0.27, and about 0.5 for each character of the length label.
  const width = [...pattern].reduce((sum, char) => sum + (char === ' ' ? 0.53 : !isLetter(char) && char !== '_' ? 0.71 : 0.8), 0)
    + 0.27 + lengthLabel(pattern).length * 0.5
  const fontSize = Math.min(45, CANVAS_SIZE / width)
  return (
    <div className="flex items-end gap-[0.27em] h-14 leading-none" style={{ fontSize }}>
      <div className="flex h-full items-end">
        {[...pattern].map((char, i) => {
          if (char === ' ') return <span key={i} className="w-[0.53em]" />
          if (!isLetter(char) && char !== '_') return <span key={i} className="w-[0.71em] text-center">{char}</span>
          return <span key={i} className="w-[0.71em] mx-[0.045em] text-center border-b-2">{char === '_' ? '' : char}</span>
        })}
      </div>
      <span className="whitespace-nowrap">{lengthLabel(pattern)}</span>
    </div>
  )
}

// Buttons shrink a little while pressed, and
// spring back on release or as soon as the pointer leaves them. This is tracked by hand rather than
// with :active, which can stay stuck on after dragging off the button.
function PressButton({ className = '', onPointerDown, children, ...props }) {
  const [pressed, setPressed] = useState(false)
  const release = () => setPressed(false)

  return (
    <button
      {...props}
      className={`${className} transition-[scale] duration-[37.5ms] ${pressed ? 'scale-90' : ''}`}
      onPointerDown={e => {
        if (e.button === 0) setPressed(true)
        onPointerDown?.(e)
      }}
      onPointerUp={release}
      onPointerLeave={release}
      onPointerCancel={release}
      onDragStart={e => e.preventDefault()}
    >
      {children}
    </button>
  )
}

const TOOL_BUTTON = `relative size-20 [@media(hover:hover)_and_(pointer:fine)]:size-10 border flex items-center justify-center overflow-hidden`

// A toggle (one with `active`) switches on as soon as it's pressed down rather than on release; a
// keyboard press switches it on with the click.
function ToolButton({ label, active, onClick, children }) {
  const toggle = active !== undefined

  function handlePointerDown(e) {
    if (toggle && e.button === 0 && !active) onClick()
  }

  return (
    <PressButton
      className={`${TOOL_BUTTON} ${active ? 'bg-black/15' : ''}`}
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={() => {
        if (!active) onClick()
      }}
      onPointerDown={handlePointerDown}
    >
      {children}
    </PressButton>
  )
}

// An "are you sure" popup. A native modal <dialog> handles focus, Escape and blocking the page for
// both mouse and touch; tapping the backdrop cancels too.
function ConfirmDialog({ open, message, confirmLabel, cancelLabel = 'Cancel', onConfirm, onCancel }) {
  const ref = useRef(null)

  useEffect(() => {
    const dialog = ref.current
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className="m-auto max-w-[calc(100vw-2rem)] border-2 border-black bg-white text-black p-6 backdrop:bg-black/40"
      style={{ fontFamily: FONT }}
      onCancel={e => {
        e.preventDefault()
        onCancel()
      }}
      // A click that lands on the <dialog> itself rather than its contents is on the backdrop.
      onClick={e => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <p className="text-4xl text-center mb-6">{message}</p>
      <div className="flex gap-4 justify-center">
        <PressButton className="border-2 px-4 py-1 text-3xl min-w-28" autoFocus onClick={onCancel}>{cancelLabel}</PressButton>
        <PressButton className="border-2 border-red-600 bg-red-500/20 px-4 py-1 text-3xl min-w-28" onClick={onConfirm}>{confirmLabel}</PressButton>
      </div>
    </dialog>
  )
}

// Opens on a win with the whole drawing history as an animation, the word underneath, and how
// long and how many strokes it took. The animation is made when the dialog opens. For the daily
// word it also shows how that compares with everyone else's, and when the next word comes up.
// Sharing sends just a line of text with a link to the drawing: for the daily word, see
// FriendTeaser and `friend` below for what the friend who follows it sees; for a bonus word,
// BonusFriendDialog.
// With a friend's drawing unlocked (`friend`, see fetchFriend), it goes side by side with the
// player's, and both are marked on the histograms.
function ShareDialog({ open, word, strokeCount, duration, daily, stats, shareId, resultSettled, friend, onDevStats, nextAt, frames, canvasRef, onClose: close }) {
  const ref = useRef(null)
  const [gif, setGif] = useState(null)
  const [copied, setCopied] = useState(false)
  function onClose() {
    setGif(null)
    setCopied(false)
    close()
  }

  useEffect(() => {
    const dialog = ref.current
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
    if (!open) return
    let cancelled = false
    ;(async () => {
      const final = await canvasRef.current.exportImage('png', { width: CANVAS_SIZE, height: CANVAS_SIZE })
      const history = await Promise.all(frames.current)
      const file = await shareGif([...history, final], word)
      if (!cancelled) setGif(file)
    })().catch(err => console.error(err))
    return () => {
      cancelled = true
    }
  }, [open, word, frames, canvasRef])

  const time = formatDuration(duration)
  const seconds = Math.floor(duration / 1000)
  const game = location.origin + location.pathname
  // Without a share id (the result couldn't be recorded), the link goes to the game instead.
  const text = daily
    ? `I drew today's thing in ${time} and ${brushStrokes(strokeCount)}! See my drawing here ${shareId ? `${game}?friend=${shareId}` : game}`
    : shareId
      ? `I drew a bonus thing in ${time} and ${brushStrokes(strokeCount)}! See my drawing here ${game}?friend=${shareId}`
      : `I drew a bonus thing in ${time} and ${brushStrokes(strokeCount)}! Draw your own thing at ${game}`

  // The share sheet on mobile (phones, tablets), or else the clipboard.
  // Desktop browsers like Chrome expose navigator.share too, but copying is nicer there.
  // userAgentData.mobile is exact but Chromium-only; elsewhere fall back to a touch-first pointer.
  async function share() {
    const isMobile = navigator.userAgentData?.mobile ?? window.matchMedia('(pointer: coarse)').matches
    if (navigator.share && isMobile) {
      try {
        await navigator.share({ text })
      } catch (err) {
        if (err.name !== 'AbortError') console.error(err)
      }
      return
    }
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      console.error(err)
    }
  }

  return (
    <dialog
      ref={ref}
      className={`m-auto ${friend ? 'w-[min(46rem,calc(100vw-2rem))]' : 'w-[min(29rem,calc(100vw-2rem))]'} border-2 border-black bg-white text-black p-6 backdrop:bg-black/40`}
      style={{ fontFamily: FONT }}
      onCancel={e => {
        e.preventDefault()
        onClose()
      }}
      onClick={e => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <CloseButton onClick={onClose} />
      {/* Dev only: swaps in made-up results to see how the histograms handle each. */}
      {import.meta.env.DEV && daily && (
        <div className="absolute top-3 left-3 flex gap-1 text-base">
          {DEV_STATS_KINDS.map(kind => (
            <button key={kind} type="button" className="border px-1 cursor-pointer" title={`Dev: ${kind} results`} onClick={() => onDevStats(kind)}>
              {kind}
            </button>
          ))}
        </div>
      )}
      <p className="text-5xl text-center mb-4">You got it!</p>
      {/* The histograms take room the GIF gives up on a short screen. */}
      {friend ? (
        <>
          <div className="grid grid-cols-2 gap-6">
            <div>
              <p className="text-2xl leading-none text-center mb-2">You</p>
              <GifPreview file={gif} reserve="36rem" />
            </div>
            <div>
              <p className="text-2xl leading-none text-center mb-2 text-(--friend)" style={{ '--friend': FRIEND_COLOR }}>Your friend</p>
              <FriendReplay replay={friend.replay} word={word} />
            </div>
          </div>
        </>
      ) : (
        <GifPreview file={gif} reserve={daily ? '33rem' : '21rem'} />
      )}
      {/* For the daily word the time and brush strokes head the histograms; bonus words have none,
          so they get the whole sentence. The numbers stand out, with the words around them small
          enough to keep it to one line. */}
      {daily ? (
        <>
          <p className="text-2xl leading-tight text-center mt-5">You drew the thing in:</p>
          <Comparison stats={stats} seconds={seconds} strokes={strokeCount} friend={friend} />
        </>
      ) : (
        <p className="text-2xl leading-tight text-center mt-5">
          You drew the thing in <b className="text-4xl">{time}</b> and <b className="text-4xl">{strokeCount}</b>{' '}
          brush stroke{strokeCount === 1 ? '' : 's'}
        </p>
      )}
      {/* The Share button centred, with the countdown tucked into the bottom right beside it. */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-3 mt-8 -mb-2">
        <div className="col-start-2 relative">
          {/* Where there's no share sheet the text is copied instead, which this note says, without
              moving anything. */}
          <p
            className="absolute bottom-full inset-x-0 mb-2 text-base leading-none text-center whitespace-nowrap"
            aria-live="polite"
          >
            {copied ? 'Copied to clipboard' : ''}
          </p>
          {/* The link waits for the result to be recorded, which gives it its share id (or for that
              to fail, when it goes to the game instead). */}
          <PressButton
            className="flex flex-col items-center border-2 bg-white px-6 pt-1 pb-1.5 min-w-28 shadow-[3px_3px_0_black] disabled:opacity-40 disabled:cursor-wait"
            disabled={!resultSettled}
            onClick={share}
          >
            <span className="text-3xl leading-tight">Share</span>
            <span className="text-lg leading-none">{daily ? 'and challenge a friend' : 'your masterpiece'}</span>
          </PressButton>
        </div>
        {daily && nextAt && (
          <p className="justify-self-end text-right text-lg leading-tight">
            Next thing in <Countdown to={nextAt} />
          </p>
        )}
      </div>
    </dialog>
  )
}

// How the player's time and brush strokes compare with everyone who's drawn today's thing.
// Each is headed by the player's own number, with the chart underneath once the results are in
// (even if the player's is the only one so far).
function Comparison({ stats, seconds, strokes, friend }) {
  const charts = stats !== null
  const time = <b className="text-4xl leading-none">{formatDuration(seconds * 1000)}</b>
  const strokeTitle = <><b className="text-4xl leading-none">{strokes}</b> brush stroke{strokes === 1 ? '' : 's'}</>
  return (
    <>
      <div className="flex gap-5 mt-2">
        <Histogram name="Time" title={time} pairs={charts && stats.seconds} yours={seconds} theirs={friend?.seconds} steps={TIME_STEPS} cap={TIME_CAP} format={s => formatDuration(s * 1000)} />
        <Histogram name="Brush strokes" title={strokeTitle} pairs={charts && stats.strokes} yours={strokes} theirs={friend?.strokes} steps={STROKE_STEPS} cap={STROKE_CAP} format={n => n} />
      </div>
      {!charts && <p className="h-[5.5rem] mt-2 text-xl text-center opacity-60">Comparing with everyone else…</p>}
    </>
  )
}

// Bar widths to choose from, in seconds and in brush strokes. Each divides its cap evenly, so the
// cap always lands on a bar boundary.
const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600]
const STROKE_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]
// The last bar ("10:00+", "1000+") never starts any higher than these.
const TIME_CAP = 600
const STROKE_CAP = 1000
// Counting the last, open-ended bar.
const MIN_BARS = 9
const MAX_BARS = 12
// Below this many results for the day, every one gets a bar of its own range before the last bar
// (unless it's past the cap); from here on the slowest 10% share the last bar, so a few very slow
// results don't squash everyone else together.
const FEW_RESULTS = 20

// Groups [value, players] pairs into between MIN_BARS and MAX_BARS bars: even ones of a width from
// `steps`, then an open-ended last bar from `cut` up, which starts no higher than `cap`. A lone
// result goes in the middle bar where it can.
function binned(pairs, steps, cap) {
  const sorted = [...pairs].sort(([a], [b]) => a - b)
  const total = sorted.reduce((sum, [, count]) => sum + count, 0)
  const low = sorted[0][0]
  let seen = 0
  const p90 = sorted.find(([, count]) => (seen += count) >= total * 0.9)[0]
  // Results past the cap go in the last bar whatever happens, so they don't stretch the rest.
  const underCap = sorted.filter(([value]) => value < cap)
  // The highest result that has to come before the last bar.
  const high = Math.min(total < FEW_RESULTS ? underCap.at(-1)?.[0] : p90, cap - 1)
  const middle = Math.floor((MIN_BARS - 1) / 2)

  function layout() {
    // Everything's past the cap: the bars run from zero up to it.
    if (underCap.length === 0) {
      const step = steps.find(s => cap / s < MAX_BARS)
      return { step, start: 0, even: cap / step }
    }
    // A lone result in the middle bar, with the widest bars that keep the axis from going below
    // zero or the last bar from starting past the cap.
    if (total === 1 && low < cap) {
      for (const step of [...steps].reverse()) {
        const start = Math.floor(low / step) * step - middle * step
        if (start >= 0 && start + (MIN_BARS - 1) * step <= cap) return { step, start, even: MIN_BARS - 1 }
      }
      // Too close to zero to be in the middle: as near to it as it gets.
      return { step: steps[0], start: 0, even: MIN_BARS - 1 }
    }
    // Otherwise the narrowest bars that fit everything from the lowest result to `high` in.
    for (const step of steps) {
      let start = Math.floor(Math.min(low, high) / step) * step
      const even = Math.max(MIN_BARS - 1, Math.floor((high - start) / step) + 1)
      if (even > MAX_BARS - 1) continue
      // Padding out to MIN_BARS mustn't push the last bar past the cap: start lower instead.
      start = Math.min(start, cap - even * step)
      if (start >= 0) return { step, start, even }
    }
    return { step: cap / (MAX_BARS - 1), start: 0, even: MAX_BARS - 1 }
  }

  const { step, start, even } = layout()
  const cut = start + even * step
  const counts = Array(even + 1).fill(0)
  const bar = value => Math.min(even, Math.floor((value - start) / step))
  for (const [value, count] of sorted) counts[bar(value)] += count
  return { counts, bar, start, cut }
}

// "(12 below average)", or "(about average)" when it rounds to nothing.
function versusAverage(pairs, yours, format) {
  const total = pairs.reduce((sum, [, count]) => sum + count, 0)
  const mean = pairs.reduce((sum, [value, count]) => sum + value * count, 0) / total
  const difference = Math.round(yours - mean)
  if (difference === 0) return '(about average)'
  return `(${format(Math.abs(difference))} ${difference < 0 ? 'below' : 'above'} average)`
}

// A small bar chart of everyone's results, with the player's own bar in black and a friend's
// (`theirs`, if any) in FRIEND_COLOR. Headed by `title`; the chart is left out while `pairs` is false.
function Histogram({ name, title, pairs, yours, theirs, steps, cap, format }) {
  return (
    <figure className="flex-1 min-w-0">
      <figcaption className="text-xl leading-none text-center">{title}</figcaption>
      {pairs && <HistogramChart name={name} pairs={pairs} yours={yours} theirs={theirs} steps={steps} cap={cap} format={format} />}
    </figure>
  )
}

// A friend's drawing and their marks on the histograms.
const FRIEND_COLOR = '#5474d6'

function HistogramChart({ name, pairs, yours, theirs, steps, cap, format }) {
  // Results fetched before the player's own was recorded don't include it yet.
  const withValue = (list, value) => (value === undefined || list.some(([v]) => v === value) ? list : [...list, [value, 1]])
  const all = withValue(withValue(pairs, yours), theirs)
  const { counts, bar, start, cut } = binned(all, steps, cap)
  const yourBar = bar(yours)
  const theirBar = theirs === undefined ? null : bar(theirs)
  const width = 200
  const height = 64
  const gap = 3
  const barWidth = (width - gap * (counts.length - 1)) / counts.length
  const tallest = Math.max(...counts)
  return (
    <>
      <p className="text-base leading-tight text-center mb-1">{versusAverage(all, yours, format)}</p>
      {theirs !== undefined && (
        <p className="text-base leading-tight text-center mb-1 text-(--friend)" style={{ '--friend': FRIEND_COLOR }}>
          Your friend: {format(theirs)}
        </p>
      )}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="block w-full h-16"
        role="img"
        aria-label={`${name} of everyone who drew today's thing, with yours in black${theirs === undefined ? '' : " and your friend's in blue"}`}
      >
        {counts.map((count, i) => {
          // Empty bars are small stubs, kept shorter than the smallest real bar.
          const barHeight = count === 0 ? 5 : Math.max(9, (count / tallest) * (height - 2))
          const x = i * (barWidth + gap)
          const y = height - barHeight
          // A bar both are in is split down the middle between them.
          if (i === yourBar && i === theirBar) {
            return (
              <g key={i}>
                <rect x={x} y={y} width={barWidth / 2} height={barHeight} fill="#000000" />
                <rect x={x + barWidth / 2} y={y} width={barWidth / 2} height={barHeight} fill={FRIEND_COLOR} />
              </g>
            )
          }
          const fill = i === yourBar ? '#000000' : i === theirBar ? FRIEND_COLOR : '#BFBFBF'
          return <rect key={i} x={x} y={y} width={barWidth} height={barHeight} fill={fill} />
        })}
        <line x1={0} x2={width} y1={height - 1} y2={height - 1} stroke="#000000" strokeWidth={2} />
      </svg>
      {/* The last bar is labelled with where it starts, as it runs on to the slowest result. */}
      <div className="flex justify-between text-lg leading-none mt-1">
        <span>{format(start)}</span>
        <span>{format(cut)}+</span>
      </div>
    </>
  )
}

// Time left until `to` (ms since the epoch), as h:mm:ss, ticking every second.
function Countdown({ to }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.ceil((to - now) / 1000))
  const pad = n => String(n).padStart(2, '0')
  return <b>{Math.floor(seconds / 3600)}:{pad(Math.floor(seconds / 60) % 60)}:{pad(seconds % 60)}</b>
}

// A notice with an OK button, and when the next daily word comes up.
function MessageDialog({ open, message, nextAt, onClose }) {
  const ref = useRef(null)

  useEffect(() => {
    const dialog = ref.current
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] border-2 border-black bg-white text-black p-6 backdrop:bg-black/40"
      style={{ fontFamily: FONT }}
      onCancel={e => {
        e.preventDefault()
        onClose()
      }}
      onClick={e => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <p className="text-3xl leading-tight text-center mb-3">{message}</p>
      {nextAt && <p className="text-2xl text-center mb-6">Next thing in <Countdown to={nextAt} /></p>}
      <div className="flex justify-center">
        <PressButton className="border-2 px-4 py-1 text-3xl min-w-28" autoFocus onClick={onClose}>OK</PressButton>
      </div>
    </dialog>
  )
}

// Milliseconds as minutes:seconds, e.g. 83000 → "1:23".
function formatDuration(ms) {
  const seconds = Math.floor(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

// The replay, tilted a touch like a photo dropped on a table, with a placeholder while it's made.
// A friend's tilts the other way. On a short screen it shrinks so the text and Share button below
// it still fit without scrolling.
function GifPreview({ file, reserve, alt = 'Replay of your drawing', friend = false }) {
  const url = useMemo(() => file && URL.createObjectURL(file), [file])
  useEffect(() => () => url && URL.revokeObjectURL(url), [url])

  return (
    <div
      className={`${friend ? 'rotate-1' : '-rotate-1'} mx-auto flex items-center justify-center text-2xl shadow-[3px_4px_8px_rgb(0_0_0/0.25)]`}
      style={{
        aspectRatio: `${SHARE_WIDTH} / ${SHARE_HEIGHT}`,
        width: `min(100%, (100dvh - ${reserve}) * ${SHARE_WIDTH / SHARE_HEIGHT})`,
      }}
    >
      {url ? <img src={url} alt={alt} className="w-full h-full" /> : 'Making…'}
    </div>
  )
}

// At most this many frames are made from a friend's replay, spread evenly through it, so a very
// long drawing still turns into an animation quickly.
const MAX_REPLAY_FRAMES = 120

// Which steps of an `n`-step replay become frames: all of them, or MAX_REPLAY_FRAMES spread out
// from the first to the last.
function frameSteps(n) {
  if (n <= MAX_REPLAY_FRAMES) return Array.from({ length: n }, (_, i) => i)
  return [...new Set(Array.from({ length: MAX_REPLAY_FRAMES }, (_, i) => Math.round((i * (n - 1)) / (MAX_REPLAY_FRAMES - 1))))]
}

// A friend's drawing as an animation like the player's own, made from its replay: steps are drawn
// on a hidden canvas and captured, the same as the player's frames were as they drew. Strokes
// added since the last frame are drawn on top; only an undo or clear in between redraws it all.
function FriendReplay({ replay, word, reserve = '36rem' }) {
  const canvas = useRef(null)
  const [file, setFile] = useState(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const states = replayStates(replay ?? [])
      const shots = []
      // The strokes on the hidden canvas.
      let shown = []
      for (const step of frameSteps(states.length)) {
        const paths = states[step]
        if (paths.length === 0) {
          shots.push(null)
          continue
        }
        // As the lists only change at the end, sharing the last shown stroke means sharing them all.
        const grown = shown.length <= paths.length && (shown.length === 0 || paths[shown.length - 1] === shown.at(-1))
        if (grown) {
          canvas.current.loadPaths(paths.slice(shown.length))
        } else {
          canvas.current.resetCanvas()
          canvas.current.loadPaths(paths)
        }
        shown = paths
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        if (cancelled) return
        shots.push(await canvas.current.exportImage('png', { width: CANVAS_SIZE, height: CANVAS_SIZE }))
      }
      // Holds on the finished drawing, as the player's own does.
      const gif = await shareGif([...shots, shots.at(-1) ?? null], word ?? '')
      if (!cancelled) setFile(gif)
    })().catch(err => console.error(err))
    return () => {
      cancelled = true
    }
  }, [replay, word])

  return (
    <>
      <GifPreview file={file} reserve={reserve} alt="Replay of your friend's drawing" friend />
      <div className="fixed -left-[10000px] top-0" aria-hidden="true">
        <DrawingCanvas ref={canvas} readOnly />
      </div>
    </>
  )
}

// Opens from a friend's link before today's word is solved: their time and brush strokes, with a
// question mark where their drawing will be once the player's solved it too. For a link from an
// earlier day there's nothing left to compare.
function FriendTeaser({ open, friend, onClose }) {
  const ref = useRef(null)

  useEffect(() => {
    const dialog = ref.current
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] border-2 border-black bg-white text-black p-6 backdrop:bg-black/40"
      style={{ fontFamily: FONT }}
      onCancel={e => {
        e.preventDefault()
        onClose()
      }}
      onClick={e => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <CloseButton onClick={onClose} />
      {friend?.past ? (
        <p className="text-3xl leading-tight text-center mt-6 mb-6">
          That drawing was for an earlier day&apos;s thing, so it can&apos;t be revealed any more.
        </p>
      ) : (
        <>
          <p className="text-4xl leading-tight text-center mt-6 mb-4">Your friend drew today&apos;s thing!</p>
          {/* Shaped like the polaroid their drawing comes in. */}
          <div
            className="rotate-1 mx-auto w-48 flex items-center justify-center border-4 border-black bg-[#fbf8f1] text-[120px] leading-none shadow-[3px_4px_8px_rgb(0_0_0/0.25)]"
            style={{ aspectRatio: `${SHARE_WIDTH} / ${SHARE_HEIGHT}` }}
            aria-label="Hidden drawing"
          >
            ?
          </div>
          {friend && (
            <p className="text-2xl leading-tight text-center mt-5">
              They got it in <b className="text-3xl">{formatDuration(friend.seconds * 1000)}</b> and{' '}
              <b className="text-3xl">{friend.strokes}</b> brush stroke{friend.strokes === 1 ? '' : 's'}.
            </p>
          )}
          <p className="text-2xl leading-tight text-center mt-3 mb-6">
            Draw the thing yourself to see their masterpiece.
          </p>
        </>
      )}
      <div className="flex justify-center">
        <PressButton className="border-2 px-4 py-1 text-3xl min-w-28" autoFocus onClick={onClose}>Let&apos;s go!</PressButton>
      </div>
    </dialog>
  )
}

// Opens from a friend's link to a bonus word they drew: their drawing as an animation, captioned
// with the word, and their time and brush strokes beneath it. Nobody else draws the same bonus
// word, so there's nothing to solve first or compare with.
function BonusFriendDialog({ open, friend, onClose }) {
  const ref = useRef(null)

  useEffect(() => {
    const dialog = ref.current
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className="m-auto w-[min(29rem,calc(100vw-2rem))] border-2 border-black bg-white text-black p-6 backdrop:bg-black/40"
      style={{ fontFamily: FONT }}
      onCancel={e => {
        e.preventDefault()
        onClose()
      }}
      onClick={e => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <CloseButton onClick={onClose} />
      <p className="text-4xl leading-tight text-center mt-6 mb-4">Your friend drew a bonus thing!</p>
      {friend && (
        <>
          <FriendReplay replay={friend.replay} word={friend.word} reserve="22rem" />
          <p className="text-2xl leading-tight text-center mt-5">
            They drew it in <b className="text-3xl">{formatDuration(friend.seconds * 1000)}</b> and{' '}
            <b className="text-3xl">{friend.strokes}</b> brush stroke{friend.strokes === 1 ? '' : 's'}.
          </p>
        </>
      )}
      <div className="flex justify-center mt-6">
        <PressButton className="border-2 px-4 py-1 text-3xl min-w-28" autoFocus onClick={onClose}>Draw your own</PressButton>
      </div>
    </dialog>
  )
}

function brushStrokes(n) {
  return `${n} brush stroke${n === 1 ? '' : 's'}`
}

// The × in a dialog's top-right corner.
function CloseButton({ onClick }) {
  return (
    <button type="button" className="absolute top-3 right-3 size-8 cursor-pointer outline-none" aria-label="Close" onClick={onClick}>
      <svg viewBox="0 0 24 24" className="size-full" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
        <path d="M5 5 L19 19 M19 5 L5 19" />
      </svg>
    </button>
  )
}

function HowToPlay({ open, onClose }) {
  const ref = useRef(null)

  useEffect(() => {
    const dialog = ref.current
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  // The whole sheet always fits on screen: the dialog is as wide as the picture can be at the
  // height left over beside the margin, padding and button (7.25rem + 8px), but never so narrow
  // that the button wraps; the picture then shrinks within it to fit the height.
  return (
    <dialog
      ref={ref}
      className="m-auto max-w-none max-h-[calc(100dvh-1rem)] w-[min(32rem,calc(100vw-1rem),max(13rem,calc((100dvh-7.25rem-8px)*var(--help-ratio)+2rem+4px)))] overflow-hidden border-2 border-black bg-white text-black p-4 open:flex flex-col backdrop:bg-black/40"
      style={{ fontFamily: FONT, '--help-ratio': HELP_RATIO }}
      onCancel={e => {
        e.preventDefault()
        onClose()
      }}
      onClick={e => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <CloseButton onClick={onClose} />
      <div
        className="min-h-0 shrink select-none"
        style={{ aspectRatio: HELP_RATIO }}
        dangerouslySetInnerHTML={{ __html: HELP_SVG }}
      />
      <div className="flex justify-center mt-4">
        <PressButton className="border-2 px-4 py-1 text-3xl min-w-28 whitespace-nowrap" autoFocus onClick={onClose}>Let's go!</PressButton>
      </div>
    </dialog>
  )
}

export default DrawTheThing
