// Individual events, World Aquatics Part Four (February 2026).
// The stage cursor is the number of recorded turns. Integer hundredths
// preserve exact ties and no frame loop or replay can score a turn twice.
import { advance, command, createRun, replayVersion, restartDive } from './replay.js'
import { HZ } from './physics.js'
import { review } from './referee.js'
import { sharedRanks } from '../lib/standings.js'
import { events, validateList } from './lists.js'
import { draw, randomStream, roster, rivalDive } from './opponents.js'

export const stages = ['preliminary', 'semi', 'final']
export const cuts = { preliminary: 18, semi: 12, final: 3 }
export const changeWindow = 1800000
const version = 1
const storageKey = 'divinghq.game.competition'
export const arcadeKey = 'divinghq.game.arcade'
const rounds = (m) => events[m.event].preset.length
export const following = (m) => stages[stages.indexOf(m.stage) + 1]

export function createCompetition(event, format, lists = {}, seed = Math.floor(Math.random() * 4294967296)) {
  if (!Object.hasOwn(events, event) || !['full', 'final', 'arcade'].includes(format))
    throw new RangeError('Unknown event')
  const schedule = format === 'full' ? stages : ['final']
  for (const s of schedule) {
    if (lists[s] !== undefined && !validateList(event, lists[s]).valid)
      throw new RangeError('Invalid statement')
  }
  // Arcade rounds belong to one player. Only practice competitions need
  // a simulated field, qualification cut, or medal race.
  const field = format === 'arcade'
    ? [{ name: '', lists: { final: [...(lists.final ?? events[event].preset)] } }]
    : roster(event, schedule, lists, format === 'full' ? 24 : 12, seed)
  const ranking = draw(
    field.map((_, i) => i),
    randomStream(seed ^ 0x4e390157),
  )
  // A standalone final starts from a simulated semi-final ranking.
  const order = format === 'full' ? ranking : ranking.reverse()
  return {
    version,
    event,
    format,
    seed,
    field,
    order,
    stage: schedule[0],
    scores: [],
    history: [],
    replayVersion,
    finalRuns: [],
    closedAt: null,
    restart: null,
  }
}

export function currentTurn(m) {
  if (m.closedAt != null) return null
  const i = m.scores.length
  const id = m.order[i % m.order.length]
  const round = 1 + Math.floor(i / m.order.length)
  const code = m.field[id].lists[m.stage][round - 1]
  return { id, round, code, key: m.stage + '-' + i }
}

export function record(m, key, points100, now = Date.now()) {
  const t = currentTurn(m)
  if (!t || t.key !== key || !validPoints(points100)) throw new RangeError('Invalid turn')
  m.scores.push(points100)
  m.restart = null
  if (m.scores.length === m.order.length * rounds(m)) m.closedAt = now
}
function validPoints(n) {
  return Number.isInteger(n) && n >= 0 && n <= 11700
}

// Signal-to-warning time is a game setting. Article 8.5.5 fixes only
// the subsequent minute. Keep this clock out of practice and replays.
export const warningAfter = 30000
export function checkDelay(run, elapsed) {
  if (elapsed < warningAfter + 60000 || run.state.tick !== 0 || run.state.stopped) return false
  const decision = review(run.state.dive, { secondsAfterWarning: 60 })
  run.state.stopped = true
  run.state.result = { ...decision, slots: [], points: 0, points100: 0 }
  run.frames[0] = { ...run.state }
  return true
}

export function playerDive(m) {
  const t = currentTurn(m)
  if (t?.id !== 0) throw new RangeError('Not a player turn')
  const first = createRun(events[m.event].height, t.code)
  if (!m.restart) return first
  // Keep only inputs between turns. Rebuild the interrupted armstand
  // to preserve its evidence frame and the two-point restart adjustment.
  for (const { tick, action } of m.restart) {
    advance(first, (tick - first.state.tick) / HZ, true)
    command(first, action)
  }
  advance(first, 3, true)
  return restartDive(first)
}

export function finishPlayer(m, key, run) {
  const t = currentTurn(m)
  const s = run.state
  if (
    t?.id !== 0 ||
    key !== t.key ||
    t.code !== s.code ||
    events[m.event].height !== s.height ||
    s.attempt !== (m.restart ? 2 : 1) ||
    (!s.stopped && s.phase !== 'done')
  )
    throw new RangeError('Wrong player turn')
  if (s.result.restart) m.restart = run.log.inputs
  else {
    // Old checkpoints can still finish. Only a whole final played with
    // this physics version can be reproduced for the high-score board.
    if (m.stage === 'final' && m.replayVersion === replayVersion && m.finalRuns?.length === t.round - 1) {
      const dive = { code: t.code, inputs: run.log.inputs }
      if (m.restart) dive.restart = m.restart
      if (s.stopped && s.tick === 0) dive.timeout = true
      m.finalRuns.push(dive)
    }
    record(m, key, s.result.points100)
  }
}

export function skipRival(m) {
  const t = currentTurn(m)
  if (!t?.id) throw new RangeError('No rival to skip')
  record(m, t.key, rivalDive(m, t).state.result.points100)
}

export function table(m, stage = m) {
  const rows = stage.order.map((id, index) => ({ id, start: index + 1, total: 0, dives: [] }))
  stage.scores.forEach((score, i) => {
    const row = rows[i % rows.length]
    row.total += score
    row.dives.push(score)
  })
  rows.sort((a, b) => b.total - a.total)
  const ranks = sharedRanks(rows)
  return rows.map((r, i) => ({ ...r, rank: ranks[i] }))
}

// Margin against the rival who would take the target place. A zero
// margin shares the place, even if the player is last in the draw.
export function gap(m, target = cuts[m.stage]) {
  const rows = table(m)
  const other = rows.filter((r) => r.id)[target - 1]
  return rows.find((r) => r.id === 0).total - (other?.total ?? 0)
}

export function status(m) {
  if (m.closedAt == null) return 'active'
  if (m.stage === 'final') return 'finished'
  return table(m).find((r) => r.id === 0).rank <= cuts[m.stage] ? 'qualified' : 'eliminated'
}

export function qualifiers(ranked, cut, withdrawn = []) {
  const eligible = ranked.filter((r) => !withdrawn.includes(r.id))
  const last = eligible[cut - 1]?.rank ?? Infinity
  return eligible.filter((r) => r.rank <= last)
}

export function changeList(m, codes, now = Date.now()) {
  if (
    status(m) !== 'qualified' ||
    now < m.closedAt ||
    now - m.closedAt > changeWindow ||
    !validateList(m.event, codes).valid
  )
    throw new RangeError('Change unavailable')
  m.field[0].lists[following(m)] = [...codes]
}

export function nextStage(m, withdrawn = []) {
  if (m.closedAt == null || !following(m)) throw new RangeError('No stage to advance')
  const through = qualifiers(table(m), cuts[m.stage], withdrawn)
  if (!through.some((r) => !r.id)) throw new RangeError('Eliminated')
  // Shuffle before a stable reverse-rank sort to draw only within ties.
  const order = draw(through, randomStream(m.seed ^ ((m.history.length + 1) * 17791)))
    .sort((a, b) => b.rank - a.rank)
    .map((r) => r.id)
  const { stage, order: previous, scores, closedAt } = m
  m.history.push({ stage, order: previous, scores, closedAt, withdrawn: [...withdrawn] })
  m.stage = following(m)
  m.order = order
  m.scores = []
  m.closedAt = null
}

export function saveCompetition(m, storage, key = storageKey) {
  try {
    ;(storage ?? window.localStorage).setItem(key, JSON.stringify(m))
    return true
  } catch {
    return false
  }
}

export function restoreCompetition(storage, key = storageKey) {
  try {
    const m = JSON.parse((storage ?? window.localStorage).getItem(key))
    if (m?.version !== version || !Number.isInteger(m.seed) || m.seed < 0 || m.seed > 4294967295) return null
    // Rebuild the draw from the original seed and submitted lists. A
    // partial write, unknown catalogue, or impossible next turn is ignored.
    const expected = createCompetition(m.event, m.format, m.field[0].lists, m.seed)
    if (JSON.stringify(m.field) !== JSON.stringify(expected.field)) return null
    for (const stage of [...m.history, m]) {
      if (stage.stage !== expected.stage || JSON.stringify(stage.order) !== JSON.stringify(expected.order))
        return null
      if (!Array.isArray(stage.scores) || !stage.scores.every(validPoints)) return null
      const n = stage.order.length * rounds(m)
      if (
        stage.scores.length > n ||
        (stage.scores.length === n ? !Number.isFinite(stage.closedAt) : stage.closedAt !== null)
      )
        return null
      if (stage !== m) {
        expected.scores = stage.scores
        expected.closedAt = stage.closedAt
        nextStage(expected, stage.withdrawn)
      }
    }
    if (
      m.restart &&
      (currentTurn(m)?.id !== 0 ||
        !Array.isArray(m.restart) ||
        m.restart.length > 1500 ||
        !m.restart.every(
          (i) =>
            Number.isInteger(i.tick) &&
            i.tick >= 0 &&
            i.tick < 1000 &&
            ['driveUp', 'left', 'right', 'centre', 'twist', 'square', 'pike', 'open'].includes(i.action),
        ))
    )
      return null
    if (m.restart != null) playerDive(m)
    // Earlier versions saved the posted name. Only the success state is needed.
    if (m.posted && ('fullName' in m.posted || 'initials' in m.posted)) {
      m.posted = { improved: !!m.posted.improved }
      saveCompetition(m, storage, key)
    }
    // Previous arcade saves included eleven simulated finalists. Keep the
    // player's completed rounds, replay inputs, and posting state on upgrade.
    if (key === arcadeKey && m.format === 'final') {
      m.scores = table(m).find((row) => row.id === 0).dives
      m.field = [m.field[0]]
      m.order = [0]
      m.format = 'arcade'
      if (m.scores.length === rounds(m)) m.closedAt ??= Date.now()
      saveCompetition(m, storage, key)
    }
    return m
  } catch {
    return null
  }
}
