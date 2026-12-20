// Maps the pq-words nouns onto Draw The Thing's categories, keeping pq-words' difficulty levels.
// Usage: node scripts/word-list/map-pq-words.mjs  (writes pq-words-mapped.json next to this script)
//
// Source: pq-words-nouns.json, the nouns from Pandaqi's pq-words (MIT, see pq-words-LICENSE;
// https://github.com/Pandaqi/pq-words).
//
// Each word gets the lowest level it appears at (core < easy < medium < hard) and exactly one
// category: its PICK category if it has one, otherwise the default for the first pq subcategory it
// appears in. Words in DROP, or only in subcategories that default to null, are left out.
import { readFile, writeFile } from 'node:fs/promises'

const SOURCE = new URL('pq-words-nouns.json', import.meta.url)
const OUT = new URL('pq-words-mapped.json', import.meta.url)

const LEVELS = ['core', 'easy', 'medium', 'hard']

// The game's categories (the ones in quickdraw-words.json), shown as a hint from the start of each game.
const CATEGORIES = [
  'creature', 'person or job', 'body part', 'food or drink', 'nature', 'space', 'vehicle', 'places & outdoors',
  'around the house', 'appliance or electronics', 'object or tool', 'clothing or accessory', 'fun & hobbies', 'toy',
  'shape or symbol',
]

// Default category for each pq subcategory; null leaves its words out unless picked.
const SUBCATEGORY = {
  'anatomy/general': 'body part',
  'animals/general': 'creature', 'animals/birds': 'creature', 'animals/farm': 'creature',
  'animals/insects': 'creature', 'animals/pets': 'creature',
  'business/general': null,
  'clothes/general': 'clothing or accessory',
  'colors/general': null,
  'creative/gaming': null, 'creative/visual': null, 'creative/writing': null,
  'digital/general': null,
  'events/general': null,
  'food/general': 'food or drink', 'food/beverages': 'food or drink', 'food/sweets': 'food or drink',
  'food/fruit': 'food or drink',
  'general/general': null,
  'items/appliances': 'appliance or electronics', 'items/general': 'object or tool',
  'items/furniture': 'around the house', 'items/household': 'object or tool', 'items/substances': null,
  'items/tools': 'object or tool', 'items/toys': 'toy',
  'military/general': null,
  'music/general': 'fun & hobbies', 'music/theory': null,
  'nature/general': 'nature', 'nature/weather': 'nature',
  'occupations/general': 'person or job',
  'people/general': 'person or job',
  'places/general': 'places & outdoors', 'places/architecture': null, 'places/inside': 'around the house',
  'science/general': null, 'science/chemistry': null, 'science/physics': null,
  'shapes/general': 'shape or symbol',
  'sports/general': 'fun & hobbies',
  'time/general': null,
  'travel/general': null,
  'vehicles/general': 'vehicle',
}

// Per-level overrides of SUBCATEGORY, for lists that are mostly too obscure or abstract to keep
// whole (the good words in them are picked instead).
const LEVEL_SUBCATEGORY = {
  'medium nature/general': null, 'hard nature/general': null, 'hard nature/weather': null,
  'medium people/general': null, 'hard people/general': null,
  'hard occupations/general': null, 'hard places/general': null, 'hard shapes/general': null,
  'hard sports/general': null, 'hard food/general': null, 'hard food/beverages': null,
  'hard animals/general': null, 'hard animals/birds': null, 'hard music/general': null,
  'hard items/household': null, 'hard items/furniture': null, 'hard items/general': null,
  'hard anatomy/general': null,
}

// Fixes to pq-words' spelling, applied before everything else (PICK and DROP use the new spelling).
const RENAME = {
  'racoon': 'raccoon', 'fortune cokoie': 'fortune cookie', 'paperclip': 'paper clip', 'scotchtape': 'sticky tape',
  'tea spoon': 'teaspoon', 'sundae ice cream': 'ice cream sundae', 'shuttle': 'space shuttle',
  'rollercoaster': 'roller coaster', 'first aid': 'first aid kit', 'egg-cup': 'egg cup', 'patchwork quilt': 'quilt',
}

// Words given a category regardless of where pq-words has them, including ones rescued from
// subcategories that default to null. Grouped by the kind of thing within each category.
const PICK = {
  'creature': `clam, oyster, spider web, beehive, antelope, armadillo, catfish, chipmunk, coyote, dachshund,
    electric eel, emu, elk, great white shark, humpback whale, komodo dragon, prairie dog, puffin, rhinoceros, skunk,
    sloth, swordfish, tadpole, tree frog, wombat, woolly mammoth, yak, sea urchin, albatross, goose, macaw,
    parakeet, stork, toucan, cuckoo,
    dragon, unicorn, werewolf, monster, witch, wizard, dwarf, giant, elf, ghost, vampire, angel, demon, gnome,
    goblin, mermaid, leprechaun, zombie, snowman`,
  'person or job': `drummer, guitarist, pianist, singer, musician, surfer, swimmer, cheerleader, archer,
    batter, coach, cyclist, diver, goalie, golfer, gymnast, racer, referee, rower, skier, wrestler, umpire, pilot,
    carpenter, florist, potter, paleontologist, house painter, used car salesman, glass blower, bride, groom,
    bridesmaid, bodybuilder, caveman, teenager, toddler, beauty queen, astronomer`,
  'body part': 'skeleton, fang, tusk, goatee, knuckle, udder',
  'food or drink': `nut, gingerbread man, bell pepper, eggplant, corn on the cob, brussels sprouts, kale, zucchini,
    onion rings, grilled cheese sandwich, hard-boiled egg, egg roll, Chinese takeaway, swiss cheese, prawn, mussel,
    pina colada`,
  'nature': `flower, leaf, tree, branch, cactus, grass, palm tree, rose, sunflower, thorn, twig, seaweed, seed, bamboo,
    bush, cherry tree, clover, daisy, fern, flowerpot, hedge, ivy, lily, moss, petal, tulip, vine, weed,
    olive branch, acorn, beanstalk, dandelion, thistle, flesh eating plant, sprout,
    stone, stick, fire, smoke, fog, snowball, feather, star, sky, full moon, nest, bird's nest, ant hill, canyon,
    coral, cornfield, earthquake, log, oasis, pond, reef, swamp, avalanche, geyser, glacier`,
  'space': `planet, falling star, shooting star, meteor, earth, rocket, UFO, space shuttle, satellite,
    Milky Way, astronaut, alien, eclipse, Ursa Major, supernova, telescope`,
  'vehicle': 'bicycle, bike, canoe, kayak, taxi, cruise ship, ferry, submarine, parachute, crane, bulldozer, caravan',
  'places & outdoors': `roof, bridge, drawbridge, aqueduct, lighthouse, windmill, obelisk, fort, fortress, arena,
    stadium, gym, petrol station, arch, balcony, porch, scaffold, observatory, pagoda, shack, statue,
    airport, farm, garden, playground, pool, zoo, amusement park, camp, campsite, circus, city, park, theme park,
    town, golf course, graveyard, construction site, flea market, petting zoo, town square, harbor, marina, ranch,
    botanical gardens, skating rink, carnival, disco, courtyard, classroom, hotel room, waiting room, dressing room,
    fence, mailbox, sidewalk, traffic light, tunnel, dam, highway, road, road sign, roundabout, speed bump,
    stop sign, street lamp, bus stop, zebra crossing, fire hydrant, scarecrow, birdhouse, well, bird bath,
    chicken coop, garden swing, clothesline, doghouse, dock, flagpole, gate, sprinkler, billboard, power pole,
    gazebo, phone booth, pier, sandcastle, firework, birdfeeder, grill`,
  'around the house': `kitchen, stairs, toilet, elevator, escalator, door, closet, drawer, faucet, drain, shower,
    bunk bed, mattress, cradle, curtain, window, rocking chair, rug, shelf, throne, crib, hammock, cot, wardrobe,
    quilt, doormat,
    fork, knife, spoon, tablespoon, teaspoon, pan, pot, bowl, plate, cup, glass, jar, kettle, jug, pitcher,
    colander, saucepan, can opener, ladle, egg cup, teapot, mug, napkin, straw, wok, skillet, cookie jar, tray`,
  'appliance or electronics': `headphones, phone, speaker, controller, keyboard, camera, microphone, megaphone,
    game console, joystick, printer, radio, turntable, CD, amplifier, stereo, tablet, lamp, light bulb, telephone,
    drone, alarm clock, ceiling fan, video camera`,
  'object or tool': `axe, nail, ladder, mop, clamp, watering can, garden hose,
    bag, flashlight, toothbrush, binoculars, anchor, flag, gift, money, penny, suitcase, stroller, lunchbox,
    litter box, perfume, shampoo, nail polish, handcuffs, safety pin, globe, credit card, price tag, button,
    matchstick, lighter, shopping cart, whistle, saddle, mouse trap, safe, torch, cuckoo clock, mannequin,
    pincushion, tweezers, flask,
    pill, band aid, crutch, cough syrup, x-ray, thermometer, wheelchair, first aid kit,
    bomb, dynamite, bow, cannon, gun, grenade, pistol, revolver, rifle, sword, spear, dagger, torpedo, trebuchet,
    quiver,
    pen, pencil, scissors, chalk, eraser, paintbrush, paper, crayon, diary, book, magazine, map, paper clip,
    journal, comic book, poster, envelope, notepad, folder, glue stick, rubber band, sticky tape, passport, ticket,
    atlas, calendar, dictionary, letter, newspaper, diploma, receipt, quill`,
  'clothing or accessory': 'tennis shoes, cleats, mitt, bib',
  'fun & hobbies': `bassoon, bongo, bugle, oboe, timpani, trombone, horn,
    roller coaster, punching bag, fishing pole, hurdle, rollerblades, ski, trapeze, Ferris wheel, hopscotch,
    ice fishing, cartwheel, carousel, billiards, javelin, mallet, scuba diving, oar, trampoline,
    portrait, painting, sculpture, easel, photograph, birthday, snowball fight, tea party`,
  'toy': 'card, dice, pawn, puzzle, robot, chess, kite, slide, swing, dominoes, pinwheel, puppet',
  'shape or symbol': 'heart, diamond, note, exclamation mark, question mark, atom',
}

// Words left out even though their subcategory is kept: abstract, not drawable, too obscure to
// guess from a drawing, a near-duplicate of a kept word, or otherwise unsuitable.
const DROP = `
  back, body, pregnant, love, virus, breath, hearing, bad breath, carsickness, earache, facelift, frostbite,
  green fingers, left wing, right wing, seasick, organ, anxiety, emotion, tension, bald, curly head, glass eye,
  wisdom tooth, double chin, ring finger, palm, pupil,
  human, animal, dog poop, pet store, reptile, insect, mammal, lioness, tigress, buck, hound, shepherd, sandcrab,
  dog biscuit, empty nest, fur, dairy cow, field mouse, rhino, bulldog, chihuahua, golden retriever, husky, pug,
  terrier, carp, blowfly, fruit fly, roly-poly, tapeworm, bluebottle, red ant, falcon, finch, raven, sparrow, mole,
  boa, viper, puma, jaguar, lynx, panther, buffalo,
  clothes, pocket, costume, laundry, flowing dress, navel piercing, rag, dress shirt, sweater vest, rubber boots,
  jewelry, athletic top, belted shorts, braces, button-down shirt, cable sweater, chinos, cocktail dress, cuff,
  exercise shorts, floaties, hem, joggers, loungewear shorts, muumuu, pantaloons, plaid, sash, sequins,
  shoulder pad, straight jacket, tent dress,
  menu, breakfast, dinner, lunch, meal, dish, food, flour, paprika, pepper, picnic, poison, recipe, salt, soy, spice,
  sugar, vegetable, vitamins, beef, pork, dog food, oil, mayo, crisps, burger, French fries, aroma, champignon,
  cinnamon, crumb, curry, dessert, filet, fingerfood, frosted pizza, marinade, margarine, mint, nutmeg, oregano,
  parsley, rosemary, sage, seasoning, sesame, taste, thyme, wheat, yeast, pesto, pizza sauce, smoked chicken,
  mousse, applesauce, cheese fondue, tofu, green peas, kidney beans, chili, salsa, sauce, stew, syrup,
  drink, alcohol, gin, liquor, rum, scotch, tequila, vodka, whisky, cider,
  fruit, citrus, berry, citron, date, mulberry, prune, cantaloupe, guava, nectarine, tangerine,
  caramel, cocoa, cream, pastry, cake batter, moorhead, spiced biscuit, sugar cookie, cotton candy, gum,
  strawberry jelly, flan,
  machine, screen, TV, smartphone, adapter, damper, fuse, sensor, valve, ventilator, power strip, baby monitor,
  time machine,
  bar, bin, code, film, label, laser, movie, pole, sickness, test, tub, present, bottleneck, clock-hand, pointer,
  quantity, protection, hairball, well cover, tile, totem, candle holder,
  cover, bureau, bookcase, sofa, corner desk, futon, lazy chair, loveseat,
  baggage, link, lucifer, pomp, mail, light, file, case, container, cask, carton, sack, can, tube, cable, chip,
  holder, packet, pod, pouch, seal, sheet, staff, tap, tin, vault, vial, water jar, canister, coffer, casket, urn,
  satchel, luggage, rack, trunk, air freshener, basin, canteen, pail, pin, guestbook,
  ballpoint pen, ice-pick, letter opener, altimeter, barometer, sextant, tachometer, jig,
  sandbox, moppet,
  sample, audio, band, beat, chain, echo, gear, groove, instrument, jingle, loop, media, melody, music, monitor,
  music player, peak, percussion, playlist, podium, record, repeat, rockband, solo, song, sound, stage, stream,
  take, tone, vibrato, vocal, volume, wave, air guitar, announcer, arrangement, bit, broadcast, channel, circuit,
  click track, concerts, console, credits, cue, delay, disk, effect, elevator music, engineer, fader, feed, fiddle,
  jazz, latency, layer, lyrics, marker, narrator, opera, orchestra, pause, pitch, plugin, producer, programming,
  promo, pulse, queue, ramp, rating, reverb, riff, rock concert, session, shortcut, single, snare, spot, string,
  surround sound, sweep, synth, teaser, template, timing, transmitter, voice, waltz, performance,
  bay, grain, gulf, nature, outside, plain, sap, wood, woods, flame, canal, ravine, dune,
  autumn, season, spring, summer, winter, rainwater, thunder,
  agent, assistent, buyer, clerk, developer, designer, director, manager, model, officer, presenter, trainer,
  secretary, police, fireman, baby-sitter, weatherwoman, cowgirl, actress, analyst, commander, curator, economist,
  general, historian, instructor, leader, millionaire, philosopher, planner, psychologist, publisher, specialist,
  store manager, technician, tutor, woodward, dealer, inspector, physical therapist, housekeeper, hair stylist,
  receptionist, shop assistant, smuggler, politician, radio-dj,
  brother, sister, son, daughter, parent, friend, group, grown-up, neighbor, nephew, niece, people, person, aunt,
  uncle, stranger, father, mother,
  country, state, world, camping, hall, station, club, cell, post, setting, homeland, booth, depot, terminal,
  studio, nursery, mine, crypt, armory, asylum, abandoned home, derelict warehouse, outpost, foundry, embassy,
  dry cleaner, drug store, discount store, convenience store, car dealership, blood bank, bomb shelter, barracks,
  dormitory, elementary school, summer cottage, wine shop, radio station, front porch, inn, manor,
  parking garage, shelter, spa, turret, hair salon, hardware store, laundromat, motel, dance studio, chapel, abbey,
  keep, shopping district, heaven, shipyard, duck pond, dump, swimming pool, hostel, villa, bungalow, cafeteria,
  hangar,
  beam, floor, ground, hole, room, wall, bubble bath, crawl space, scullery,
  point, polygon, area, form, plane, shape, web, parallelogram,
  board, field, game, net, race, shot, ice hockey, table tennis, jumper, loser, winner, match, player, sport, team,
  exercise, fitness, goal, dive, box, club, mat, weight, rowing, world cup, sail, handball, base, catch, champion,
  checkmate, defense, free kick, guard, home, hoops, jog, league, offense, penalty, play, quarter, ride, tie,
  tournament, triathlon, decathlon, volley, polo, squash, slalom, street soccer, softball, roulette, slot machine,
  beach volleybal, dugout, tag, rink,
  aircraft, bumper, taxi cab, cabrio, cockpit, engine, snow scooter, station wagon, steamship, shipwreck,
  cabriolet, exhaust pipe, flotsam, mine car, roadster, tailgater, transportation, ladder truck,
  ice, bowtie, freckle, athlete, outer space, orbit
`

const list = text => text.split(',').map(w => w.trim()).filter(Boolean)

const source = JSON.parse(await readFile(SOURCE, 'utf8'))

// Every occurrence of every word, in level order and then pq-words' own order.
const occurrences = []
for (const level of LEVELS) {
  for (const [category, subcategories] of Object.entries(source[level])) {
    for (const [subcategory, words] of Object.entries(subcategories)) {
      const key = `${category}/${subcategory}`
      if (!(key in SUBCATEGORY)) throw new Error(`No default category for pq-words "${key}"`)
      const levelKey = `${level} ${key}`
      const defaultCategory = levelKey in LEVEL_SUBCATEGORY ? LEVEL_SUBCATEGORY[levelKey] : SUBCATEGORY[key]
      for (const raw of words) occurrences.push({ word: RENAME[raw] ?? raw, raw, level, defaultCategory })
    }
  }
}

const pick = new Map()
for (const [category, words] of Object.entries(PICK)) {
  if (!CATEGORIES.includes(category)) throw new Error(`PICK has unknown category "${category}"`)
  for (const word of list(words)) {
    if (pick.has(word)) throw new Error(`"${word}" is picked for both "${pick.get(word)}" and "${category}"`)
    pick.set(word, category)
  }
}
const drop = new Set(list(DROP))

// Catch typos: every word named above must be one pq-words has.
const known = new Set(occurrences.map(o => o.word))
const rawKnown = new Set(occurrences.map(o => o.raw))
const unknown = [
  ...Object.keys(RENAME).filter(w => !rawKnown.has(w)),
  ...[...pick.keys(), ...drop].filter(w => !known.has(w)),
]
if (unknown.length > 0) throw new Error(`Not in pq-words: ${[...new Set(unknown)].join(', ')}`)
const both = [...drop].filter(w => pick.has(w))
if (both.length > 0) throw new Error(`Both picked and dropped: ${both.join(', ')}`)

const chosen = new Map() // word -> { level, category }
for (const { word, level, defaultCategory } of occurrences) {
  if (drop.has(word)) continue
  const existing = chosen.get(word)
  if (existing?.category) continue
  const category = pick.get(word) ?? defaultCategory
  // The level is the lowest one the word appears at, even if that occurrence's list isn't kept.
  chosen.set(word, { level: existing?.level ?? level, category })
}

const out = Object.fromEntries(LEVELS.map(level => [level, {}]))
for (const [word, { level, category }] of chosen) {
  if (!category) continue
  ;(out[level][category] ??= []).push(word)
}

const lines = ['{']
LEVELS.forEach((level, i) => {
  const categories = Object.keys(out[level]).sort()
  lines.push(`  ${JSON.stringify(level)}: {`)
  categories.forEach((category, j) => {
    const words = out[level][category].sort((a, b) => a.localeCompare(b))
    lines.push(`    ${JSON.stringify(category)}: ${JSON.stringify(words)}${j < categories.length - 1 ? ',' : ''}`)
  })
  lines.push(`  }${i < LEVELS.length - 1 ? ',' : ''}`)
})
lines.push('}')
await writeFile(OUT, `${lines.join('\n')}\n`)

const counts = LEVELS.map(level => `${level} ${Object.values(out[level]).flat().length}`)
console.log(`Wrote ${counts.join(', ')} words to ${OUT.pathname}`)
