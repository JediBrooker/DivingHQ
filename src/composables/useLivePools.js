// Per-event live-state map (P5 of the redesign), the concurrent-pool
// engine for ControlViewV2.
//
// Heads up: the old single-pool Control Room kept ONE currentActive /
// scoresThisRound / judgeTiles for the focused event and dropped any socket
// result whose event_id didn't match it. Fine for one pool, but the rail
// can show two Live pools at once, so a score for a NON-focused pool still
// has to update THAT pool's tiles and arm its advance, without touching
// the focused pool or stealing the operator's center.
//
// This composable keys live state by event_id and routes each
// score_received / judge_signal to the matching pool. The frozen
// trim/sync/match math is untouched; this only changes WHERE the
// already-computed result is applied. Pure + DB-less (no socket, no
// fetch, no DOM) so it is unit-tested in test/live-pools.test.js; the
// caller (P6's Live mode) wires the socket in and runs the
// history/advance side-effects off the {allScoresIn} return.
import { reactive } from 'vue'
import { heldAward } from './useScoreTrim.js'

export function makePoolState() {
  return {
    roster: [], // the live QUEUE for this event (server-ordered: round, order)
    currentIndex: -1, // cursor into roster[]; -1 = nothing active
    currentActive: null, // roster[currentIndex], the live row
    activeInfo: null, // flat display object for the stage header
    scoresThisRound: {}, // judge_id -> numeric score
    judgeTiles: [], // [{ judgeIndex, judgeId, score, scored, signaled }]
    advanceArmed: false, // set when the active dive's last score lands
    // True when advanceArmed came from putting stored scores back
    // (restoreLiveScores) rather than from the last score landing live.
    // The card doesn't run its auto-next countdown off that.
    armedByRestore: false,
    // The referee's Failed / Cap on the live dive, { call, cap, at }, so
    // scores put back afterwards are held to it too. `at` is the liveSeq
    // it was heard at, 0 when it came from the server.
    refereeCall: null,
    rediveSeq: 0, // bumped on a re-dive so the card restarts its clock
    // Every live change to the dive on the stage (a score, a call, a
    // re-dive) takes the next number. A read of the server's copy notes
    // the number when it goes out (liveMark), and restoreLiveScores keeps
    // only what came in after that over what the server said.
    liveSeq: 0,
    liveAt: {}, // judge_id -> liveSeq when that judge's score came in live
  }
}

// Where the pool's live changes are up to, for a read of the dive that's
// about to go out. See restoreLiveScores.
export function liveMark(pool) {
  return (pool && pool.liveSeq) || 0
}

// The flat display object behind a pool's stage header. diveDescription
// (frozen seam #2, src/composables/useDiveLabel.js) is passed in by the
// caller so this stays dependency-free and unit-testable.
export function buildActiveInfo(row, diveDescription) {
  if (!row) return null
  return {
    name: row.full_name,
    country: row.country_code || null,
    code: `${row.dive_code || ''}${row.position || ''}`,
    dd: row.dd != null && row.dd !== '' ? `DD ${row.dd}` : '',
    get desc() { return typeof diveDescription === 'function' ? diveDescription(row) : row.description || '' },
    round_number: row.round_number,
    club_name: row.club_name || null,
    club_code: row.club_code || null,
    partner_name: row.partner_name || null,
    partner_country: row.partner_country || null,
    team_name: row.team_name || null,
    team_code: row.team_code || null,
  }
}

// The READY/JUDGING/DIVING precedence ladder (JUDGING wins over DIVING
// wins over READY), unchanged from the old single-pool screen. Kept as a
// pure helper so each LivePoolCard's status computed is unit-testable.
export function deriveStatus({ hasActive, scoresInCount, clockExpired }) {
  if (!hasActive) return 'ready'
  if (scoresInCount > 0) return 'judging'
  if (clockExpired) return 'diving'
  return 'ready'
}

// Move a pool's cursor to roster[idx]: the pure half of "put this diver
// up". Sets the cursor, resolves the active row, clears scores, re-inits
// tiles, builds the header info. The side effects (set_active_diver emit,
// shot clock) stay with the caller.
export function selectDiver(pool, idx, numberOfJudges, diveDescription) {
  if (!pool || !Array.isArray(pool.roster)) return false
  if (idx < 0 || idx >= pool.roster.length) return false
  pool.currentIndex = idx
  pool.currentActive = pool.roster[idx]
  pool.scoresThisRound = {}
  pool.judgeTiles = initJudgeTiles(numberOfJudges)
  pool.activeInfo = buildActiveInfo(pool.currentActive, diveDescription)
  pool.advanceArmed = false
  pool.armedByRestore = false
  pool.refereeCall = null
  pool.liveAt = {}
  return true
}

// The next roster row to put on the stage after index `from` (-1 for the
// first). A pool's roster is the competing queue (competingQueue below), but
// the /roster payload it's cut from keeps withdrawn rows and reserves, and
// advancing onto one had the operator calling a diver who wasn't there, so
// this steps over them whatever it's given. -1 when the queue has nothing
// left. A mid-event withdrawal (roster_changed) goes through rebaseQueue.
export function nextQueueIndex(roster, from) {
  if (!Array.isArray(roster)) return -1
  for (let i = Math.max(-1, from) + 1; i < roster.length; i++) {
    const r = roster[i]
    if (r && !r.withdrawn_at && !r.is_reserve) return i
  }
  return -1
}

export function initJudgeTiles(n) {
  const tiles = []
  for (let i = 1; i <= (parseInt(n) || 0); i++) {
    tiles.push({ judgeIndex: i, judgeId: null, score: '—', scored: false, signaled: false })
  }
  return tiles
}

// Find the roster row that matches the server's AUTHORITATIVE active-diver
// payload (the set_active_diver shape persisted in event_live_state and
// replayed via state_update / get_active_diver). Match by competitor +
// round, unique within an event (one dive per competitor per round).
// Returns the roster index, or -1 when there is no payload or it can't be
// mapped (roster/payload drift). Pure -> lets ControlViewV2 restore a
// reopened mid-meet pool to the diver who is actually live instead of
// resetting the judges' panel to roster[0]. Unit-tested.
export function rosterIndexForActive(roster, active) {
  if (!Array.isArray(roster) || !active || active.competitor_id == null) return -1
  return roster.findIndex(
    (r) =>
      r &&
      String(r.competitor_id) === String(active.competitor_id) &&
      Number(r.round_number) === Number(active.round_number),
  )
}

// The rows that actually dive, in queue order. /roster returns withdrawn
// and reserve rows too (the Manager draws them as separate bands), and
// stepping through those put a scratched diver or Reserve 1 up on every
// judge's screen. round_order is null for both, which also covers a
// server that predates the is_reserve column.
export function competingQueue(roster) {
  if (!Array.isArray(roster)) return []
  return roster.filter((r) => r && !r.withdrawn_at && !r.is_reserve && r.round_order != null)
}

// Swap a pool onto a freshly fetched roster without losing its place.
// Withdrawals, promotions and late entries change the queue mid-meet, and
// the live diver has to stay live through that. If they're still in the
// queue the cursor just follows them. If they were the one withdrawn, the
// cursor sits just before whoever was next after them, so Next picks up
// from the right spot. currentActive is left alone either way: the dive
// on the blocks keeps its tiles and scores.
export function rebaseQueue(pool, roster) {
  if (!pool) return
  const next = competingQueue(roster)
  const prev = Array.isArray(pool.roster) ? pool.roster : []
  const active = pool.currentActive
  pool.roster = next
  if (!active) return
  const idx = rosterIndexForActive(next, active)
  if (idx >= 0) {
    pool.currentIndex = idx
    return
  }
  const oldIdx = rosterIndexForActive(prev, active)
  for (let i = oldIdx + 1; oldIdx >= 0 && i < prev.length; i++) {
    const at = rosterIndexForActive(next, prev[i])
    if (at >= 0) {
      pool.currentIndex = at - 1
      return
    }
  }
  pool.currentIndex = next.length - 1
}

// A pool's completed dives, most recent first, for the History column.
// /history is ordered round ASC, name ASC, and just reversing it put the
// reverse-alphabetical diver on top of each round rather than the dive
// that had just finished. The pool walks its queue in order, so within a
// round the later queue position is the later dive. A dive whose diver
// isn't in the queue any more (withdrawn after diving) goes to the bottom
// of its round.
export function historyNewestFirst(rows, queue) {
  if (!Array.isArray(rows)) return []
  const key = (r) => `${r?.competitor_id}:${Number(r?.round_number)}`
  const pos = new Map((Array.isArray(queue) ? queue : []).map((r, i) => [key(r), i]))
  return rows.slice().sort((a, b) => {
    const round = Number(b.round_number) - Number(a.round_number)
    if (round) return round
    const pa = pos.get(key(a))
    const pb = pos.get(key(b))
    if (pa != null && pb != null) return pb - pa
    if (pa != null) return -1
    if (pb != null) return 1
    return String(b.diverName || '').localeCompare(String(a.diverName || ''))
  })
}

// Where a pool picks up when the server has nobody on the blocks. For an
// event that hasn't had a dive yet that's the first diver, announced (the
// Start Event case). But the server also drops its diver when an event is
// finalised, so an undone finalise, or a Control Room opened after one,
// landed here too and put round 1 diver 1 back up for everyone, on a dive
// that already had its scores. So it goes by how far the meet got: the
// furthest dive in queue order with any scores. Short of a full panel,
// that dive was still going, put it back up. Full, the one after it goes
// up. Full and nothing after it (every dive in), it stays on the board
// and nothing is sent, so nobody's panel moves and Finalise is next.
// Going by the furthest dive rather than the first gap means a dive the
// operator deliberately moved past on a short panel doesn't come back.
// `history` is /api/events/:id/history (judge_scores per dive).
// Returns { index, announce }, index -1 for an empty queue.
export function resumeIndex(roster, history, numberOfJudges) {
  const first = nextQueueIndex(roster, -1)
  const key = (r) => `${r?.competitor_id}:${Number(r?.round_number)}`
  const judged = new Map()
  for (const h of Array.isArray(history) ? history : []) {
    judged.set(key(h), Array.isArray(h?.judge_scores) ? h.judge_scores.length : 0)
  }
  let furthest = -1
  for (let i = first; i >= 0; i = nextQueueIndex(roster, i)) {
    if (judged.has(key(roster[i]))) furthest = i
  }
  if (furthest < 0) return { index: first, announce: first >= 0 }
  const panel = parseInt(numberOfJudges) || 0
  if (panel > 0 && judged.get(key(roster[furthest])) < panel) return { index: furthest, announce: true }
  const after = nextQueueIndex(roster, furthest)
  return after >= 0 ? { index: after, announce: true } : { index: furthest, announce: false }
}

// Apply a score_received to ONE pool's state. Same matching the old
// single-pool handler did, minus its focused-event short-circuit. Returns
// { matched, allScoresIn } so the caller can run the DOM/event side
// effects (history card, shot clock, auto-advance).
export function applyScore(pool, data, numberOfJudges) {
  const a = pool && pool.currentActive
  if (!a) return { matched: false, allScoresIn: false }
  if (data.event_id !== a.event_id) return { matched: false, allScoresIn: false }
  if (data.competitor_id !== a.competitor_id) return { matched: false, allScoresIn: false }
  if (data.round_number !== a.round_number) return { matched: false, allScoresIn: false }

  if (data.judge_id) {
    pool.scoresThisRound[data.judge_id] = parseFloat(data.score)
    pool.liveSeq = (pool.liveSeq || 0) + 1
    if (!pool.liveAt) pool.liveAt = {}
    pool.liveAt[data.judge_id] = pool.liveSeq
  }

  // Tile match: by judge_number, else by judge_id, else first unscored.
  let tile = data.judge_number
    ? pool.judgeTiles.find((t) => t.judgeIndex === parseInt(data.judge_number))
    : pool.judgeTiles.find((t) => t.judgeId === data.judge_id)
  if (!tile) tile = pool.judgeTiles.find((t) => !t.scored)
  if (tile) {
    tile.judgeId = data.judge_id
    tile.scored = true
    tile.score = parseFloat(data.score).toFixed(1)
  }

  const totalJudges = parseInt(numberOfJudges) || 0
  const scoresIn = Object.keys(pool.scoresThisRound).length
  const allScoresIn = totalJudges > 0 && scoresIn >= totalJudges
  if (allScoresIn && !pool.advanceArmed) {
    pool.advanceArmed = true
    pool.armedByRestore = false
  }
  return { matched: true, allScoresIn }
}

// Put the server's copy of the live dive on ONE pool. selectDiver starts
// every dive with empty tiles and only a live score_received used to fill
// them, so a Control Room that stood a pool up again (a reload, a second
// laptop, a socket that dropped while judges scored, an undone finalise)
// sat on "Waiting for 5 more judge scores" with all five stored. The
// judges' keypads are shut by then, so Next or Finalise never armed and
// Skip was the only way out.
//
// `dive` is GET /api/events/:id/dive-panel: { event_id, competitor_id,
// round_number, referee_call, referee_cap, scores: [{ judge_id,
// judge_number, score }] }, re-dive set-asides already left out.
//
// The dive is rebuilt from it, not topped up. A reconnect that only added
// the scores it was missing kept the old panel up after a re-dive called
// from another device while the socket was down, with Next still armed,
// and pressing it closed the re-dive on two of five scores. A Failed or
// Cap from elsewhere kept the awards from before it too. So the tiles end
// up as exactly what the server has, except for whatever came in live
// after the read went out (`since`, from liveMark): a score or a call
// heard then is newer than the answer, and it stays.
//
// Scores are keyed by judge_id like applyScore's, so a judge whose score
// also comes in live isn't counted twice, and each lands on its own seat's
// tile (synchro Exec / Sync groups go by seat number). A judge's referee
// signal stays on their tile. A score the pool had that the server no
// longer counts was set aside by a re-dive this pool never heard about, so
// rediveSeq moves the way applyRedive moves it: the card drops any
// auto-next countdown and gives the diver a fresh clock. A full panel arms
// the pool, marked armedByRestore when it wasn't armed already, so the
// card leaves its countdown alone and the operator presses Next (or
// Finalise) themselves. A short one disarms it.
// Returns { matched, allScoresIn } like applyScore.
export function restoreLiveScores(pool, dive, numberOfJudges, { since = 0 } = {}) {
  const a = pool && pool.currentActive
  if (!a || !dive) return { matched: false, allScoresIn: false }
  if (String(dive.event_id) !== String(a.event_id)) return { matched: false, allScoresIn: false }
  if (String(dive.competitor_id) !== String(a.competitor_id)) return { matched: false, allScoresIn: false }
  if (Number(dive.round_number) !== Number(a.round_number)) return { matched: false, allScoresIn: false }

  const tiles = Array.isArray(pool.judgeTiles) ? pool.judgeTiles : []
  const had = pool.scoresThisRound || {}
  const liveAt = pool.liveAt || {}

  // What came in live after the read went out, on the seat it came in on.
  const kept = []
  for (const [judgeId, at] of Object.entries(liveAt)) {
    if (at <= since || had[judgeId] == null) continue
    const tile = tiles.find((t) => t.judgeId === judgeId)
    kept.push({ judge_id: judgeId, judge_number: tile ? tile.judgeIndex : null, score: had[judgeId] })
  }
  const keptIds = new Set(kept.map((k) => k.judge_id))

  // Same for the call. Otherwise the server's, which a re-dive clears.
  const heard = pool.refereeCall && pool.refereeCall.at > since ? pool.refereeCall : null
  pool.refereeCall = heard || (dive.referee_call ? { call: dive.referee_call, cap: dive.referee_cap, at: 0 } : null)
  const call = pool.refereeCall

  const fromServer = (Array.isArray(dive.scores) ? dive.scores : [])
    .filter((s) => s && s.judge_id != null && !keptIds.has(String(s.judge_id)))

  pool.scoresThisRound = {}
  for (const tile of tiles) {
    tile.judgeId = null
    tile.scored = false
    tile.score = '—'
  }
  for (const s of [...kept, ...fromServer]) {
    const v = heldAward(parseFloat(s.score), call?.call, call?.cap)
    if (!Number.isFinite(v)) continue
    if (pool.scoresThisRound[s.judge_id] != null) continue
    pool.scoresThisRound[s.judge_id] = v
    const seat = parseInt(s.judge_number)
    let tile = Number.isFinite(seat) ? tiles.find((t) => t.judgeIndex === seat) : null
    if (!tile || tile.scored) tile = tiles.find((t) => !t.scored)
    if (tile) {
      tile.judgeId = s.judge_id
      tile.scored = true
      tile.score = v.toFixed(1)
    }
  }

  if (Object.keys(had).some((id) => pool.scoresThisRound[id] == null)) {
    pool.rediveSeq = (pool.rediveSeq || 0) + 1
  }

  const totalJudges = parseInt(numberOfJudges) || 0
  const scoresIn = Object.keys(pool.scoresThisRound).length
  const allScoresIn = totalJudges > 0 && scoresIn >= totalJudges
  if (allScoresIn && !pool.advanceArmed) {
    pool.advanceArmed = true
    pool.armedByRestore = true
  } else if (!allScoresIn && totalJudges > 0) {
    pool.advanceArmed = false
    pool.armedByRestore = false
  }
  return { matched: true, allScoresIn }
}

// Apply a referee re-dive to ONE pool. The server marks the round's score
// rows 'redive' until each judge scores again, so the live dive starts
// over: empty tiles, no count, Next disarmed. rediveSeq lets the card
// notice and restart its clock (the active diver didn't change, so its
// usual "new diver" watch won't fire). Returns true when it matched.
export function applyRedive(pool, data, numberOfJudges) {
  const a = pool && pool.currentActive
  if (!a || !data) return false
  if (String(data.event_id) !== String(a.event_id)) return false
  if (String(data.competitor_id) !== String(a.competitor_id)) return false
  if (Number(data.round_number) !== Number(a.round_number)) return false
  pool.scoresThisRound = {}
  pool.judgeTiles = initJudgeTiles(numberOfJudges)
  pool.advanceArmed = false
  pool.armedByRestore = false
  // A re-dive is a fresh dive: the server clears the call on it too.
  pool.refereeCall = null
  pool.liveAt = {}
  pool.liveSeq = (pool.liveSeq || 0) + 1
  pool.rediveSeq = (pool.rediveSeq || 0) + 1
  return true
}

// Apply a referee Failed ('failed') or Cap ('cap') call to ONE pool. The
// server has already rewritten the stored scores and says so with
// referee_action_failed / referee_action_cap, but the tiles still showed
// the awards from before it until the next diver. Bring what's in line
// with the call (heldAward: 0 for a failed dive, nothing above the
// declared maximum for a cap). The dive stays complete, so Next stays
// as it was. Returns true when it matched the live dive.
export function applyRefereeCall(pool, data, call) {
  const a = pool && pool.currentActive
  if (!a || !data) return false
  if (String(data.event_id) !== String(a.event_id)) return false
  if (String(data.competitor_id) !== String(a.competitor_id)) return false
  if (Number(data.round_number) !== Number(a.round_number)) return false
  const held = (v) => heldAward(v, call, data.cap_value)
  // Remembered for scores put back after this (restoreLiveScores).
  pool.liveSeq = (pool.liveSeq || 0) + 1
  pool.refereeCall = { call, cap: data.cap_value, at: pool.liveSeq }
  for (const id of Object.keys(pool.scoresThisRound || {})) {
    pool.scoresThisRound[id] = held(pool.scoresThisRound[id])
  }
  for (const tile of pool.judgeTiles || []) {
    if (tile.scored) tile.score = held(parseFloat(tile.score)).toFixed(1)
  }
  return true
}

// Apply a judge_signal (a judge flagging the referee) to ONE pool's tile.
export function applyJudgeSignal(pool, data) {
  const a = pool && pool.currentActive
  if (!a) return false
  if (data.event_id !== a.event_id) return false
  if (data.competitor_id !== a.competitor_id) return false
  if (Number(data.round_number) !== Number(a.round_number)) return false
  const tile = pool.judgeTiles.find((t) => t.judgeIndex === parseInt(data.judge_number))
  if (tile) tile.signaled = !!data.signaled
  return true
}

// The composable: a reactive event_id -> pool-state map plus a single
// router that applies a socket result to the RIGHT pool by event_id,
// never short-circuiting on the focused pool.
export function useLivePools() {
  const pools = reactive({})

  function poolFor(eventId) {
    if (!pools[eventId]) pools[eventId] = makePoolState()
    return pools[eventId]
  }

  // numberOfJudges may be a value or a (eventId) => n lookup, since each
  // pool can run a different panel size.
  function routeScore(data, numberOfJudges) {
    if (!data || data.event_id == null) return { matched: false, allScoresIn: false }
    const pool = pools[data.event_id]
    if (!pool) return { matched: false, allScoresIn: false }
    const n = typeof numberOfJudges === 'function' ? numberOfJudges(data.event_id) : numberOfJudges
    return applyScore(pool, data, n)
  }

  function routeSignal(data) {
    if (!data || data.event_id == null) return false
    const pool = pools[data.event_id]
    if (!pool) return false
    return applyJudgeSignal(pool, data)
  }

  return { pools, poolFor, routeScore, routeSignal }
}
