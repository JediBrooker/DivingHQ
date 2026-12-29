// Fictional competitors. A draw, a list and a dive each have a separate
// stream so watching replays never changes the rest of the event.
import { catalogue, lookupDive } from './catalogue.js'
import { events } from './lists.js'
import { HZ } from './physics.js'
import { createRun, command, advance, demonstration } from './replay.js'

export function randomStream(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 4294967296
  }
}

export function draw(items, random) {
  const order = [...items]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  return order
}

const names = {
  w: 'Mia Ana Sofia Lulu Ava Ada Isla Camila Nina Alex Tess Zoë Lin Sara Aria Lara Léa Kira Imani Maya Nia Erin Ruby',
  m: 'Tom Kai Luca Paul Max Cole Finn Bruno Noah Alex Will Theo Bo Emil Yuri Noel Hugo Riku Jules Arlo Leo Owen Nate',
}
const family =
  'Park Vidal Novak Chen Shah Ross Bell Cruz Tan Stone Reyes Kim Luo Ramos Ali Chen Morel Ito Costa Lam Aziz Wong Holt'.split(
    ' ',
  )

export function roster(event, stages, lists, count, seed) {
  const { height, preset } = events[event]
  const random = randomStream(seed)
  const competitors = draw(
    names[event[0]].split(' ').map((n, i) => n + ' ' + family[i]),
    random,
  )
  const player = { name: '', lists: Object.fromEntries(stages.map((s) => [s, [...(lists[s] ?? preset)]])) }
  const field = [player]
  for (const name of competitors.slice(0, count - 1)) {
    // One high-DD choice per group, plus a distinct extra number on
    // men's springboard. An athlete can repeat their list in later stages.
    // The saved draw is reconstructed from its seed. Keep the original
    // opponent pool stable when adding the player's free-position twists.
    const options = draw(
      catalogue.filter((d) => d.height === height && !(d.group === 5 && d.position === 'D')),
      random,
    )
    const groups = draw([...new Set(options.map((d) => d.group))], random).slice(0, preset.length)
    const preferred = preset.map((code) => lookupDive(height, code))
    const selected = groups.map((g) => {
      // Weight choices towards the event preset. Picking uniformly from
      // the shared catalogue gives the women's field too many 109Cs.
      const pool = random() < 0.7 ? preferred : options
      return pool.find((d) => d.group === g) ?? options.find((d) => d.group === g)
    })
    if (selected.length < preset.length)
      selected.push(options.find((d) => !selected.some((other) => other.number === d.number)))
    const codes = draw(
      selected.map((d) => d.code),
      random,
    )
    field.push({
      name,
      spread: 0.84 + random() * 0.95,
      lists: Object.fromEntries(stages.map((s) => [s, [...codes]])),
    })
  }
  return field
}

const reference = new Map()
export function rivalDive(m, turn) {
  const { code, id, round } = turn
  const { height } = events[m.event]
  const key = height + '-' + code
  if (!reference.has(key)) reference.set(key, demonstration(height, code).log.inputs)
  const inputs = reference.get(key)
  const random = randomStream(m.seed ^ Math.imul(0x9e3779b1, id + 32 * round + 256 * m.history.length))
  const spread = m.field[id].spread * (random() < 0.05 ? 1.6 : 1)
  const jitter = (n) => Math.round((random() + random() + random() - 1.5) * spread * n)
  const drive = jitter(6),
    square = jitter(3),
    opening = jitter(6)
  const run = createRun(height, code)
  for (const { tick, action } of inputs) {
    const offset = tick === inputs[0].tick ? drive : action === 'open' ? opening : square
    advance(run, Math.max(0, tick + offset - run.state.tick) / HZ, true)
    command(run, action)
  }
  advance(run, 4, true)
  return run
}
