// Builds Draw The Thing's word lists by merging the Quick, Draw! words with the pq-words nouns.
// Usage: node scripts/word-list/build.mjs [--max-level medium] [--seed 1]
//
// Writes:
//   worker/daily-words.json  the game's words, in the order they come up as daily words (bonus
//                            words are picked from it too): every word at or below --max-level
//                            (default medium), shuffled with --seed so the same options always give
//                            the same order, and no two days in a row sharing a category
//   words.csv                every word at every level for review, with where it came from
//
// Sources, both in this folder:
//   quickdraw-words.json  Google Creative Lab's Quick, Draw! categories (CC BY 4.0,
//                         https://github.com/googlecreativelab/quickdraw-dataset), with our own
//                         categories and levels (edit by hand)
//   pq-words-mapped.json  Pandaqi's pq-words nouns (MIT, see pq-words-LICENSE), mapped onto our
//                         categories by map-pq-words.mjs (run that first after changing it)
//
// A word in both lists keeps its Quick, Draw! category and level. Near-duplicates are folded into
// one word by DUPLICATES.
import { readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'

const QUICKDRAW = new URL('quickdraw-words.json', import.meta.url)
const PQ = new URL('pq-words-mapped.json', import.meta.url)
const CSV_OUT = new URL('words.csv', import.meta.url)
const DAILY_OUT = new URL('../../worker/daily-words.json', import.meta.url)

const LEVELS = ['core', 'easy', 'medium', 'hard']

const CATEGORIES = [
  'creature', 'person or job', 'body part', 'food or drink', 'nature', 'space', 'vehicle', 'places & outdoors',
  'around the house', 'appliance or electronics', 'object or tool', 'clothing or accessory', 'fun & hobbies', 'toy',
  'shape or symbol',
]

// Near-duplicates: each word on the left is left out in favour of the one on the right, which keeps
// its own category and level. Either can come from either source.
const DUPLICATES = {
  // Spellings and forms of the same word
  'tennis racket': 'tennis racquet', 'bowtie': 'bow tie', 'water slide': 'waterslide', 'grape': 'grapes',
  'pea': 'peas', 'drum': 'drums', 'bath': 'bathtub', 'glasses': 'eyeglasses', 'reading glasses': 'eyeglasses',
  'motorcycle': 'motorbike', 'fire engine': 'firetruck', 'phone': 'cell phone', 'street lamp': 'streetlight',
  'rollerblades': 'rollerskates', 'puck': 'hockey puck', 'pingpong ball': 'ping pong', 'swing': 'swing set',
  'UFO': 'flying saucer', 'matchstick': 'matches', 'bike': 'bicycle', 'journal': 'diary', 'skiing': 'ski',
  'wrestling': 'wrestler', 'gymnastics': 'gymnast', 'cycling': 'cyclist',
  // Things a drawing can't tell apart
  'pan': 'frying pan', 'skillet': 'frying pan', 'saucepan': 'pot', 'pitcher': 'jug', 'tablespoon': 'spoon',
  'teaspoon': 'spoon', 'rug': 'carpet', 'cradle': 'crib', 'cot': 'crib', 'candlestick': 'candle',
  'torch': 'flashlight', 'penny': 'coin', 'band aid': 'bandage', 'pistol': 'gun', 'revolver': 'gun',
  'bag': 'backpack', 'flowerpot': 'house plant', 'tennis shoes': 'shoe', 'shirt': 't-shirt', 'trousers': 'pants',
  'coat': 'jacket', 'pearl necklace': 'necklace', 'wedding ring': 'ring', 'viola': 'violin', 'bugle': 'trumpet',
  'horn': 'trumpet', 'rag doll': 'doll', 'pawn': 'chess', 'freight train': 'train', 'full moon': 'moon',
  'falling star': 'shooting star', 'meteor': 'shooting star', 'snow': 'snowflake',
  'bunny': 'rabbit', 'puppy': 'dog', 'kitten': 'cat', 'lamb': 'sheep', 'alligator': 'crocodile',
  'turtle': 'sea turtle', 'toad': 'frog', 'tree frog': 'frog', 'bumblebee': 'bee', 'dove': 'pigeon',
  'hawk': 'eagle', 'chimpanzee': 'monkey', 'leopard': 'cheetah', 'ox': 'bull', 'racehorse': 'horse',
  'monarch butterfly': 'butterfly', 'great white shark': 'shark', 'humpback whale': 'whale', 'inchworm': 'worm',
  'kid': 'boy', 'cook': 'chef', 'musician': 'singer', 'professor': 'teacher', 'ballet dancer': 'ballerina',
  'hairstylist': 'barber', 'bridesmaid': 'bride', 'toddler': 'baby',
  'biscuit': 'cookie', 'apple juice': 'juice', 'pasta': 'spaghetti', 'macaroni': 'spaghetti',
  'hard-boiled egg': 'egg', 'rotten egg': 'egg', 'corn on the cob': 'corn', 'cherry tomatoes': 'tomato',
  'vegetable soup': 'soup', 'pea soup': 'soup', 'fruit cake': 'cake', 'ice cream cone': 'ice cream',
  'cheeseburger': 'hamburger', 'chips': 'fries', 'shrimp': 'prawn', 'lemon juice': 'lemon',
  'prison': 'jail', 'cottage': 'cabin', 'shack': 'hut', 'cathedral': 'church', 'grocery store': 'supermarket',
  'botanical gardens': 'garden', 'petting zoo': 'zoo', 'theme park': 'amusement park', 'campsite': 'camp',
  'town': 'city', 'fortress': 'fort', 'gallery': 'art gallery', 'diner': 'restaurant', 'arena': 'stadium',
  'highway': 'road',
}

const { values: args } = parseArgs({
  options: { 'max-level': { type: 'string', default: 'medium' }, seed: { type: 'string', default: '1' } },
})
const maxLevel = LEVELS.indexOf(args['max-level'])
if (maxLevel < 0) throw new Error(`--max-level must be one of ${LEVELS.join(', ')}`)
const seed = Number(args.seed)
if (!Number.isInteger(seed)) throw new Error('--seed must be a whole number')

const quickdraw = JSON.parse(await readFile(QUICKDRAW, 'utf8')).map(w => ({ ...w, source: 'quickdraw' }))
const pq = Object.entries(JSON.parse(await readFile(PQ, 'utf8'))).flatMap(([level, categories]) =>
  Object.entries(categories).flatMap(([category, words]) => words.map(word => ({ word, category, level, source: 'pq-words' }))),
)

// Quick, Draw! first, so it wins any word the two share.
const byWord = new Map()
for (const entry of [...quickdraw, ...pq]) {
  if (!CATEGORIES.includes(entry.category)) throw new Error(`"${entry.word}" has unknown category "${entry.category}"`)
  if (!LEVELS.includes(entry.level)) throw new Error(`"${entry.word}" has unknown level "${entry.level}"`)
  const key = entry.word.toLowerCase()
  if (!byWord.has(key)) byWord.set(key, entry)
}

const problems = Object.entries(DUPLICATES).flatMap(([dropped, kept]) => [
  ...(byWord.has(dropped.toLowerCase()) ? [] : [`"${dropped}" isn't in either list`]),
  ...(byWord.has(kept.toLowerCase()) ? [] : [`"${kept}" isn't in either list`]),
  ...(kept in DUPLICATES ? [`"${kept}" is kept but also dropped`] : []),
])
if (problems.length > 0) throw new Error(`DUPLICATES: ${problems.join('; ')}`)
for (const dropped of Object.keys(DUPLICATES)) byWord.delete(dropped.toLowerCase())

const words = [...byWord.values()].sort((a, b) => a.word.localeCompare(b.word))

// A seeded random number generator (mulberry32), returning floats in [0, 1).
function seededRandom(state) {
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Shuffles, then moves along any word whose category matches the day before's, swapping in the
// next word that doesn't (or leaving it if none is left).
function dailyOrder(list) {
  const random = seededRandom(seed)
  const order = [...list]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  for (let i = 1; i < order.length; i++) {
    if (order[i].category !== order[i - 1].category) continue
    const j = order.findIndex((w, k) => k > i && w.category !== order[i - 1].category)
    if (j > 0) [order[i], order[j]] = [order[j], order[i]]
  }
  return order
}

const daily = dailyOrder(words.filter(w => LEVELS.indexOf(w.level) <= maxLevel))

const asJson = list => `[\n${list.map(({ word, category, level }) => `  ${JSON.stringify({ word, category, level })}`).join(',\n')}\n]\n`
const csvField = value => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)
await writeFile(DAILY_OUT, asJson(daily))
await writeFile(CSV_OUT, `word,category,level,source\n${words.map(w => [w.word, w.category, w.level, w.source].map(csvField).join(',')).join('\n')}\n`)

const count = level => words.filter(w => w.level === level).length
console.log(`Wrote ${words.length} words (${LEVELS.map(l => `${l} ${count(l)}`).join(', ')}) to words.csv`)
console.log(`Wrote ${daily.length} daily words (${args['max-level']} and below, seed ${seed}) to worker/daily-words.json`)
