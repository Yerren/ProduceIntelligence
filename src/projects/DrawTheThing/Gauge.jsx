import { useEffect, useRef } from 'react'
import gaugeUrl from './assets/guage.svg'
import arrowUrl from './assets/arrow.svg'

// The hot/cold gauge, in its own module so the Just For Fun page can show it without loading the game.

// guage.svg's viewBox.
const GAUGE = { x: -581, y: 345, width: 755.9, height: 392 }
// Where the arrow's tip lands at -1, 0 and +1, in guage.svg's coordinates: the middle of the
// coloured band's left end, its top, and its right end.
const GAUGE_TARGETS = { [-1]: [-492.05, 684.43], 0: [-207.6, 455.75], 1: [76.8, 676.3] }
// arrow.svg's viewBox size, its tip, and the centre and outer radius of the ring at its base.
const ARROW = { width: 52.9, height: 307.2, tip: [31.1, 0], base: [21.49, 286.51], baseRadius: 20.75 }

const angleTo = (from, to) => (Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

// The centre of the circle through three points.
function circumcentre([ax, ay], [bx, by], [cx, cy]) {
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
  const a = ax * ax + ay * ay
  const b = bx * bx + by * by
  const c = cx * cx + cy * cy
  return [(a * (by - cy) + b * (cy - ay) + c * (ay - by)) / d, (a * (cx - bx) + b * (ax - cx) + c * (bx - ax)) / d]
}

// The arrow pivots on its base from the one point that's the same distance from all three targets,
// and is scaled so its tip reaches them.
const PIVOT = circumcentre(GAUGE_TARGETS[-1], GAUGE_TARGETS[0], GAUGE_TARGETS[1])
const ARROW_SCALE = distance(PIVOT, GAUGE_TARGETS[0]) / distance(ARROW.base, ARROW.tip)
// How far to turn the arrow from upright to point at each target (it doesn't quite point straight
// up as drawn).
const ARROW_ANGLE = angleTo(ARROW.base, ARROW.tip)
const TURN = Object.fromEntries(Object.entries(GAUGE_TARGETS).map(([score, target]) => [score, angleTo(PIVOT, target) - ARROW_ANGLE]))
// The view runs down from the top of the gauge to the bottom of the arrow's base, or the bottom of
// the gauge if that's lower, so neither is cut off.
const GAUGE_VIEW_HEIGHT = Math.max(GAUGE.height, PIVOT[1] + ARROW.baseRadius * ARROW_SCALE - GAUGE.y)
// Height over width of the gauge's view.
export const GAUGE_ASPECT = GAUGE_VIEW_HEIGHT / GAUGE.width

// A new reading within this much of the last one (scores run -1 to +1) makes the arrow wiggle,
// overshooting and settling back, so a reply that barely moves it still shows it arrived.
export const WIGGLE_THRESHOLD = 0.05
// How far either side of its target the arrow swings, in degrees, and how long the wiggle takes.
const WIGGLE_OVERSHOOT = 1
const WIGGLE_MS = 400
// Each swing of the wiggle eases in and out like a pendulum (easeInOutSine), slowing to a stop at
// each end before heading back.
const WIGGLE_EASING = 'cubic-bezier(0.37, 0, 0.63, 1)'
// The arrow's move to a new score starts gently, speeds up, and slows to rest on it (easeInOutCubic).
const MOVE_MS = 500
const MOVE_EASING = 'cubic-bezier(0.65, 0, 0.35, 1)'

// The arrow's turn for a score, straight between -1, 0 and +1.
function gaugeTurn(score) {
  const s = Math.max(-1, Math.min(1, score))
  return s < 0 ? TURN[0] + (TURN[0] - TURN[-1]) * s : TURN[0] + (TURN[1] - TURN[0]) * s
}

// The hot/cold gauge, with its arrow pointing at `score` (resting on 0 until there is one). The
// view's origin is the pivot, so the arrow turns about it. `reading` names the reply `score` came
// from: when it changes to one whose score is within WIGGLE_THRESHOLD of where the arrow was (the
// same score included, and 0 before a word's first score), the arrow wiggles on its way there.
function Gauge({ score, reading, width, height, label, className }) {
  const wiggleRef = useRef(null)
  const last = useRef({ reading, score })

  useEffect(() => {
    const previous = last.current
    last.current = { reading, score }
    if (reading === previous.reading || reading === undefined || score === undefined) return
    // With no score yet the arrow was resting on 0.
    const from = previous.score ?? 0
    if (Math.abs(score - from) > WIGGLE_THRESHOLD) return
    // The outer group turns to the new score as usual; this one adds an even swing past it in the
    // direction it moved (towards hot when it didn't move at all), the same distance short of it,
    // and back. The middle swing is twice as far, so it gets twice as long.
    const over = WIGGLE_OVERSHOOT * (Math.sign(score - from) || 1)
    const animation = wiggleRef.current?.animate(
      [
        { transform: 'rotate(0deg)', easing: WIGGLE_EASING },
        { transform: `rotate(${over}deg)`, offset: 0.25, easing: WIGGLE_EASING },
        { transform: `rotate(${-over}deg)`, offset: 0.75, easing: WIGGLE_EASING },
        { transform: 'rotate(0deg)' },
      ],
      WIGGLE_MS,
    )
    return () => animation?.cancel()
  }, [reading, score])

  return (
    <svg
      viewBox={`${GAUGE.x - PIVOT[0]} ${GAUGE.y - PIVOT[1]} ${GAUGE.width} ${GAUGE_VIEW_HEIGHT}`}
      width={width}
      height={height}
      className={className}
      role="img"
      aria-label={label}
    >
      <image href={gaugeUrl} x={GAUGE.x - PIVOT[0]} y={GAUGE.y - PIVOT[1]} width={GAUGE.width} height={GAUGE.height} />
      <g style={{ transform: `rotate(${gaugeTurn(score ?? 0)}deg)`, transformOrigin: '0 0', transition: `transform ${MOVE_MS}ms ${MOVE_EASING}` }}>
        <g ref={wiggleRef} style={{ transformOrigin: '0 0' }}>
          <image
            href={arrowUrl}
            width={ARROW.width}
            height={ARROW.height}
            transform={`scale(${ARROW_SCALE}) translate(${-ARROW.base[0]} ${-ARROW.base[1]})`}
          />
        </g>
      </g>
    </svg>
  )
}

export default Gauge
