// The only information uploaded on request is the final dive list,
// timed game actions, and the total to check against the replay.
import { events, validateList } from './lists.js'
import { advance, command, createRun, replayVersion, restartDive } from './replay.js'
import { HZ } from './physics.js'
import { status, table } from './competition.js'

export function finalEntry(m) {
  if (
    status(m) !== 'finished' ||
    m.replayVersion !== replayVersion ||
    m.finalRuns?.length !== events[m.event].preset.length
  )
    return null
  const total = table(m).find((row) => !row.id).total
  return { version: replayVersion, dives: m.finalRuns, total }
}

const actions = new Set(['driveUp', 'pike', 'tuck', 'open', 'twist', 'square', 'left', 'right', 'centre'])
function play(run, inputs) {
  if (!Array.isArray(inputs) || inputs.length > 1500) return false
  const s = run.state
  for (const input of inputs) {
    const { tick, action } = input ?? {}
    if (!Number.isInteger(tick) || tick < s.tick || tick >= 1000 || !actions.has(action)) return false
    if ((action === 'tuck' || action === 'pike') && (action === 'tuck') !== (s.dive.position === 'C'))
      return false
    advance(run, (tick - s.tick) / HZ, true)
    if (s.stopped || s.contactTick !== null) return false
    command(run, action)
  }
  advance(run, 8, true)
  return s.stopped || s.phase === 'done'
}

// Server-side. Never trust a submitted score, judge mark, or dive difficulty.
// Bound the work before stepping the simulation, including referee restarts.
export function verifyFinal(event, entry) {
  if (!Object.hasOwn(events, event) || entry?.version !== replayVersion) return null
  const { dives, total } = entry
  const { height, preset } = events[event]
  if (!Number.isInteger(total) || !Array.isArray(dives) || dives.length !== preset.length) return null
  if (
    !validateList(
      event,
      dives.map((d) => d?.code),
    ).valid
  )
    return null
  let points = 0
  for (const dive of dives) {
    let run = createRun(height, dive.code)
    if (dive.restart !== undefined) {
      if (!play(run, dive.restart) || !run.state.result.restart) return null
      run = restartDive(run)
    }
    if (dive.timeout === true && Array.isArray(dive.inputs) && !dive.inputs.length) continue
    if (!play(run, dive.inputs) || run.state.result.restart) return null
    points += run.state.result.points100
  }
  return total === points ? points : null
}
