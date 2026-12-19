// In-memory stand-in for the meet server. Use the same queue, panel and
// scoring reducers as the operator's console without a socket or outbox.
import { computed, reactive } from 'vue'
import { applyJudgeSignal, applyRedive, applyRefereeCall, applyScore, makePoolState, nextQueueIndex, selectDiver } from './useLivePools.js'
import { diveDescription } from './useDiveLabel.js'
import { orderWorkflowStateFor } from './useControlStage.js'
import { heldAward, livePanel } from './useScoreTrim.js'
import { sharedRanks } from '../lib/standings.js'

const seats = [1, 2, 3, 4, 5]
const marks = {
  clean: [6.5, 7, 7.5, 8, 8.5],
  vertical: [8, 8.5, 8.5, 8, 9],
  splash: [6, 6.5, 7, 7, 7.5],
}

// Springboard, World Aquatics Part Four Appendix 9.
function entries(height) {
  return height === 3 ? [
    ['Mia Park', 'BAY', ['105B', 2.4, 'clean']],
    ['Zoe Silva', 'SUN', ['105C', 2.2, 'vertical']],
    ['Ava Chen', 'TID', ['107C', 2.8, 'splash']],
  ] : [
    ['Kai Reed', 'TID', ['103B', 1.7, 'vertical'], ['203C', 2, 'clean']],
    ['Luis Lima', 'BAY', ['103C', 1.6, 'clean'], ['205C', 3, 'splash']],
    ['Noah Tan', 'SUN', ['105C', 2.4, 'splash'], ['203B', 2.3, 'vertical']],
  ]
}

function diveRow(event, [full_name, country_code, ...dives], round) {
  const [code, dd, cue] = dives[round]
  const turns = { 3: '1½', 5: '2½', 7: '3½' }
  const description = `${code[0] === '1' ? 'Forward' : 'Back'} ${turns[code[2]]} Somersaults`
  return {
    event_id: event.id, competitor_id: full_name, full_name, country_code, round_number: round + 1,
    dive_code: code.slice(0, -1), position: code.at(-1), description, dd, cue,
    scores: null, call: null, edits: [],
  }
}

function historyCard(row) {
  const panel = livePanel(row.scores.map((value, i) => ({ judge_number: i + 1, value })), seats.length, 'individual', row.dd)
  return { ...row, row, name: row.full_name, round: row.round_number, score_ids: seats, panel }
}

function standings(pool, history) {
  const totals = new Map()
  for (const row of pool.roster) {
    if (!totals.has(row.full_name)) totals.set(row.full_name, null)
  }
  for (const { name, panel } of history) {
    totals.set(name, (totals.get(name) ?? 0) + panel.total)
  }
  const sorted = Array.from(totals, ([name, total]) => ({ name, total }))
    .sort((a, b) => (b.total ?? -1) - (a.total ?? -1))
  const ranks = sharedRanks(sorted)
  return sorted.map((row, i) => ({ ...row, rank: row.total === null ? null : ranks[i] }))
}

export function createDemoEvent(height) {
  const event = reactive({
    id: `demo-${height}`, name: 'Harbour Cup', height: `${height} m`, event_type: 'individual',
    number_of_judges: seats.length, total_rounds: height === 3 ? 1 : 2,
    status: height === 3 ? 'Live' : 'Upcoming',
  })
  const pool = reactive(makePoolState())
  let divers = entries(height)
  function buildQueue() {
    pool.roster = Array.from({ length: event.total_rounds }, (_, r) => divers.map(d => diveRow(event, d, r))).flat()
  }
  buildQueue()
  if (event.status === 'Live') selectDiver(pool, 0, seats.length, diveDescription)

  const history = computed(() => pool.roster.filter(d => d.scores).map(historyCard).reverse())
  const state = reactive({
    event, pool, controlled: false, collecting: false,
    step: computed(() => orderWorkflowStateFor(event)),
    present: divers.map(([name]) => name),
    history,
    standings: computed(() => standings(pool, history.value)),
    last: computed(() => nextQueueIndex(pool.roster, pool.currentIndex) < 0),
    setup() {
      switch (state.step) {
        case 'check-in':
          if (!state.present.length) return
          divers = divers.filter(([name]) => state.present.includes(name))
          buildQueue()
          event.check_in_done_at = Date.now()
          break
        case 'random':
          for (let i = divers.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1))
            ;[divers[i], divers[j]] = [divers[j], divers[i]]
          }
          buildQueue()
          event.dive_order_randomised_at = Date.now()
          break
        case 'sign-off': event.dive_order_signed_off_at = Date.now(); break
        case 'start':
          selectDiver(pool, 0, seats.length, diveDescription)
          event.status = 'Live'
      }
    },
    receiveMark() {
      const i = pool.judgeTiles.findIndex(tile => !tile.scored)
      if (i >= 0) score(i + 1, marks[pool.currentActive.cue][i])
    },
    judge(mark) {
      if (pool.advanceArmed || !Number.isInteger(mark * 2) || typeof mark !== 'number' || mark < 0 || mark > 10) return
      marks[pool.currentActive.cue].forEach((v, i) => score(i + 1, i === 2 ? mark : v))
      if (state.last) event.status = 'Completed'
    },
    signal() {
      applyJudgeSignal(pool, { ...pool.currentActive, judge_number: 3, signaled: !pool.judgeTiles[2].signaled })
    },
    action(type, data) {
      const row = pool.currentActive
      if (!state.controlled || !row) return
      if (type === 'referee_redive' && applyRedive(pool, data, seats.length)) {
        state.collecting = false
        row.scores = null
        row.call = null
        row.edits = []
      } else if (type === 'referee_failed_dive' || type === 'referee_cap_scores') {
        const call = type === 'referee_failed_dive' ? 'failed' : 'cap'
        if (!applyRefereeCall(pool, data, call)) return
        row.call = call
        if (call === 'failed') seats.forEach(n => score(n, 0))
        else if (pool.advanceArmed) recordPanel()
      }
      // Hold and resume are already handled by the injected meet-hold store.
    },
    amend(row, seat, value, reason) {
      if (!row.scores || row.call || !seats.includes(seat)) return
      row.edits.push({ seat, from: row.scores[seat - 1], value, reason })
      if (row === pool.currentActive) score(seat, value)
      else row.scores[seat - 1] = value
    },
    advance() {
      state.collecting = false
      if (state.last) event.status = 'Completed'
      else selectDiver(pool, nextQueueIndex(pool.roster, pool.currentIndex), seats.length, diveDescription)
    },
  })

  function recordPanel() {
    state.collecting = false
    pool.currentActive.scores = pool.judgeTiles.map(tile => Number(tile.score))
  }

  function score(seat, award) {
    const call = pool.refereeCall
    const { allScoresIn } = applyScore(pool, {
      ...pool.currentActive, judge_id: 'J' + seat, judge_number: seat,
      score: heldAward(award, call?.call, call?.cap),
    }, seats.length)
    if (allScoresIn) recordPanel()
  }
  return state
}
