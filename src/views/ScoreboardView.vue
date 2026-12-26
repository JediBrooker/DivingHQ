<script setup>
import { hasResultProfile } from '@/lib/resultProfile'
import { uiText } from '../lib/copy.js'
import { ref, computed, onMounted, onUnmounted, watch, defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { isNativeApp, nativeShareUrl } from '@/lib/native-platform'
import { showError } from '@/composables/useNotify'
import { Share2 } from '@lucide/vue'
import { useAuthStore } from '@/stores/auth'
import { useSocket } from '@/composables/useSocket'
import { useSocketEvent } from '@/composables/useSocketEvent'
import {
  annotatedScores,
  groupedSynchroScoresForDisplay,
  trimCount,
  synchroGroupDropCount,
  synchroJudgeGroups,
} from '@/composables/useScoreCategories'
import { diveDescription } from '@/composables/useDiveLabel'
import { livePanel, heldAward } from '@/composables/useScoreTrim'
import { sharedRanks, placeOf } from '@/lib/standings'
import { divesLeft, scoreToClose } from '@/lib/catchUp'
import { normaliseActiveDiver } from '@/lib/activeDiver'
import { invalidateEventScores } from '@/lib/idbCache'
import { SCOREBOARD_LIVE_TTL_MS, SCOREBOARD_ARCHIVE_TTL_MS } from '@/lib/cache-policy'
import { resolveOverlay, overlayClasses } from '@/lib/overlayParts'
import { indexRecordMarks, marksForDive, isChipMark, withoutBook } from '@/lib/recordMarks'
import { fmtDate, ordinal, rankClass } from '@/lib/format'
import DiverIdentity from '@/components/DiverIdentity.vue'
import ScoreHistoryButton from '@/components/ScoreHistoryButton.vue'
import JargonTip from '@/components/JargonTip.vue'
import MeetsBrowser from '@/components/scoreboard/MeetsBrowser.vue'
import SponsorRotation from '@/components/scoreboard/SponsorRotation.vue'
import RecordChip from '@/components/scoreboard/RecordChip.vue'

const native = isNativeApp()
async function shareResultLink() {
  try {
    await nativeShareUrl(currentEventId.value ? `/scoreboard/${currentEventId.value}` : '/scoreboard', currentEvent.value?.name || uiText('DivingHQ results'))
  } catch (error) { showError(error.message || uiText('Could not share this result link.')) }
}

// The judge ranking table only renders once someone expands it on a
// recap, so it isn't worth shipping to every live board, projector and
// OBS overlay (each /broadcast/all pane is a full boot of this view).
//
// MeetsBrowser stays static on purpose. Until /api/archive lands and
// selectEvent runs, a deep link renders list mode for a moment, so a lazy
// MeetsBrowser would still be fetched on every deep link, just one round
// trip later, and the list page itself would pay that extra hop too.
const JudgeRankingTable = defineAsyncComponent(() => import('@/components/JudgeRankingTable.vue'))

const route  = useRoute()
const router = useRouter()
const auth = useAuthStore()
const { t } = useI18n()
const socket = useSocket({ spectator: true })

// Broadcast / kiosk mode: when the URL ends in /broadcast we
// hide the page chrome (header, dashboard link) so a venue
// projector shows just the standings and active diver. Toggled
// purely via the URL so a meet operator can switch a screen
// into kiosk mode without leaving the page.
const broadcastMode = computed(() => route.params.mode === 'broadcast')

// Stream-overlay mode, chroma-key friendly, for OBS and friends. Hides the
// page chrome and every panel background so the streaming software can key
// the colour out cleanly. Set the colour with ?bg=<hex>; the default is the
// vivid green (#00ff44) OBS expects, and an operator whose lighting throws
// green spill can pass e.g. ?bg=ff00ff.
//
// Which shape we render is resolveOverlay's call, not ours, and App.vue asks
// the same function whether to draw the app chrome. When the two of them
// each kept their own list of magic strings they drifted, and the operator
// found out live: sidebar over the chroma key, or no chroma key at all.
const overlay     = computed(() => resolveOverlay(route.query))
const overlayMode = computed(() => overlay.value.active)
const overlayBg   = computed(() => {
  const raw = String(route.query.bg || '').replace(/^#/, '').trim()
  return /^[0-9a-fA-F]{6}$/.test(raw) ? `#${raw}` : '#00ff44'
})

// Browsable list of every Live + Completed meet. Used as the
// landing state of the page; the user picks one and we pivot
// into either the live broadcast layout or the recap layout.
const events = ref([])
const clubsList = ref([])
// Total events sitting in the DiveRecorder results archive, shown
// in the header next to the live/completed operational counts, and
// links through to /results-archive. Null until the count lands.
const archiveTotal = ref(null)
const loadingList = ref(false)
const meetsFromCache = ref(false)

// The club filter options and the "N archived" count are list-mode only
// (MeetsBrowser's props and the list header). Fetch them the first time
// the view is actually showing the list, not on a deep link or a
// broadcast pane that never will. Once per mount. A mount straight onto
// the list does it inline in onMounted, so the loading state still
// waits for the clubs exactly like it always has; ensureListData covers
// arriving at the list later (breadcrumb, Back from a deep link).
let listDataRequested = false
function fetchClubs() {
  return auth.cachedApiFetch('/api/archive/clubs', {
    cache: { onUpdate(fresh) { if (Array.isArray(fresh)) clubsList.value = fresh } },
  })
}
// Headline count of the DiveRecorder results archive for the
// header line. Fire-and-forget, a failure just hides the "N
// archived" link, it never blocks the live list.
function fetchArchiveStats() {
  fetch('/api/dr-archive/stats', { credentials: 'same-origin' })
    .then(r => (r.ok ? r.json() : null))
    .then(s => { if (s && Number.isFinite(s.events)) archiveTotal.value = s.events })
    .catch(() => {})
}
function ensureListData() {
  if (listDataRequested) return
  listDataRequested = true
  fetchClubs().then((cls) => {
    if (Array.isArray(cls.data)) clubsList.value = cls.data
  })
  fetchArchiveStats()
}

const currentEventId = ref(null)
const currentEvent = computed(() => events.value.find(e => String(e.id) === String(currentEventId.value)) || null)
// The URL names an event but selectEvent hasn't run yet (it waits for the
// /api/archive list, which is where currentEvent comes from). Neither the
// meets list nor its header belongs on screen in the meantime.
const deepLinkPending = computed(() => !currentEventId.value && !!route.params.eventId)

// Filter state (search / country / year / height / club / status,
// plus the sort + view-mode preferences) and the meets-browsing
// computeds live inside the MeetsBrowser component now, see
// src/components/scoreboard/MeetsBrowser.vue. The parent still owns
// the master `events` list (it's also consumed by the detail
// surfaces) and the derived `liveEvents` array (the header summary
// line "{n} live now" reads it too).

const liveEvents = computed(() => events.value.filter(e => e.status === 'Live'))
const upcomingEvents = computed(() => events.value.filter(e => e.status === 'Upcoming'))
const completedEvents = computed(() => events.value.filter(e => e.status === 'Completed'))

// Up Next: filter the server's queue to skip the current active
// diver (so they don't appear as both "current performer" and "up
// next"). Returns the FULL remaining queue, the panel below scrolls
// when the list overflows ~10 rows. Empty array → panel hides.
//
// Also drops the head-of-queue when the centre block is rendering
// it as the "On Deck" placeholder (no live active diver yet) so
// the same diver doesn't appear in both spots.
const upcomingDisplay = computed(() => {
  if (!upcoming.value?.length) return []
  const active = activeDiver.value?.diverName
  const activeId = activeDiver.value?.competitor_id
  const round  = Number(activeDiver.value?.round_number)
  let list = upcoming.value
  // Active diver currently mid-dive, exclude their queue row. Same
  // (competitor, round) key the Control Room matches on; the name is only
  // a fallback for a row that somehow comes without an id.
  if (active) {
    list = list.filter(u => !(
      Number(u.round_number) === round
      && (activeId && u.competitor_id
        ? String(u.competitor_id) === String(activeId)
        : u.full_name === active)
    ))
  } else {
    // No active diver, so the head of the queue is already being
    // shown in the centre as "On Deck", drop it from this list.
    list = list.slice(1)
  }
  return list
})

// Centre-block performer: the live active diver when one is
// announced, otherwise the head of the upcoming queue rendered as
// "On Deck". Keeps the spectator scoreboard from sitting on
// "Waiting..." mid-meet, between rounds, or before the operator has
// clicked Next Diver, the audience can still see who's about to
// dive. Normalised to the shape activeDiver carries so the
// downstream template doesn't branch on data source.
const centrePerformer = computed(() => {
  if (activeDiver.value) {
    return { kind: 'active', ...activeDiver.value }
  }
  const next = upcoming.value?.[0]
  if (next) {
    return {
      kind: 'next',
      round_number: next.round_number,
      competitor_id: next.competitor_id || null,
      partner_id:    next.partner_id    || null,
      diverName:     next.full_name,
      partner_name:  next.partner_name  || null,
      country_code:  next.country_code  || null,
      club_name:     next.club_name     || null,
      team_name:     next.team_name     || null,
      diveCode:      next.dive_code ? `${next.dive_code}${next.position || ''}` : null,
      dd:            next.dd ?? null,
      description:   next.description || null,
      position:      next.position || null,
    }
  }
  return null
})

const countries = computed(() => {
  const seen = new Map()
  for (const e of events.value) {
    if (!e.country_code) continue
    if (!seen.has(e.country_code)) {
      seen.set(e.country_code, { code: e.country_code, org_name: e.org_name })
    }
  }
  return [...seen.values()].sort((a, b) => a.code.localeCompare(b.code))
})

const years = computed(() => {
  const set = new Set()
  for (const e of events.value) if (e.created_at) set.add(new Date(e.created_at).getFullYear())
  return [...set].sort((a, b) => b - a)
})

const heights = computed(() => {
  const set = new Set()
  for (const e of events.value) if (e.height) set.add(e.height)
  return [...set]
})

const historyItems = ref([])
const standings = ref([])
const upcoming = ref([])         // next ≤5 dives queued, populated for Live events

// Show-more pagination: Completed Dives defaults to 5 cards
// (most-recent round of a 5-judge meet usually fits a single round
// of dives in view), Up Next stays at a tighter 3-row preview
// because the audience really only needs to see "who's next + on
// deck". Both have a toggle to expand to the full set.
//
// preview / rest split: the toggle button is rendered INSIDE the
// v-for after the last preview entry so it stays at a fixed visual
// position when the list expands, extra entries drop down below the
// button instead of pushing it off-screen.
const HISTORY_PREVIEW_COUNT  = 5
const UP_NEXT_PREVIEW_COUNT  = 3
const historyShowAll = ref(false)
const upNextShowAll  = ref(false)
const historyPreview = computed(() =>
  historyItems.value.slice(0, HISTORY_PREVIEW_COUNT),
)
const upcomingPreview = computed(() =>
  upcomingDisplay.value.slice(0, UP_NEXT_PREVIEW_COUNT),
)
const leaderboardRounds = ref([])     // [{ round_number, rankings: [...] }]
const standingsTab = ref('final')     // 'final' | 'by-round'
const expandedRound = ref(null)       // currently expanded round in by-round view
// Recap density toggle. ON by default → the Final tab shows only
// the final standings (rank · diver · total points), the calm
// audience-facing summary. Toggling it OFF expands every diver into
// their full dive-by-dive scoresheet (dive code, DD, each judge's
// score, dive total). Scoped to the Final tab, the By-Round tab is
// its own cumulative leaderboard.
const finalScoresOnly = ref(true)
const activeDiver = ref(null)
// Per-judge scores arriving live for the active diver, in
// judge_number order. Pushed by score_received, cleared whenever
// state_update broadcasts a new active diver/round. Renders as
// the inline pills under the Current Performer block, replacing
// the older fullscreen score-overlay UX.
const liveJudgeScores = ref([])
// The get_active_diver ask whose answer (the live dive's stored scores)
// hasn't landed yet, see askActiveDiver.
let pendingAsk = null
// Completed-event archive payload, only populated when the selected
// event has status === 'Completed'. Drives the dive breakdown,
// podium and event-stats panels.
const archiveResults = ref(null)
// Record marks for the record chip, see recordIndex further down.
const payloadRecords = ref([])
const liveRecords = ref([])

// Panel for the current event: `[{judge_id, judge_number,
// full_name, country_code, club_code, org_name, club_name}, …]`
// ordered by judge_number. Drives:
//   * tooltips on every score chip ("J3, Maria Schmidt · GER ·
//     Munich Diving Club. Click to open judge analysis.")
//   * the RouterLink each chip wraps → /judge-profile/<id>
// Populated from /api/scoreboard/:id (live) or /api/archive/:id/
// results (completed). Empty when the panel hasn't been seated yet
// (rare, pre-meet scoreboard), chips fall back to a non-clickable
// rendering with a "panel not assigned" tooltip.
const eventPanel = ref([])

// O(1) lookup for chip rendering. Built off eventPanel; rebuilt
// whenever the panel ref updates.
const panelByNumber = computed(() => {
  const map = new Map()
  for (const j of eventPanel.value) {
    if (j && j.judge_number != null) map.set(Number(j.judge_number), j)
  }
  return map
})

// Per-dive judge-rank map keyed by `${judge_id}:${competitor_id}:
// Per-dive ranks: ${judge_id}:${competitor_id}:${round_number}.
// Populated eagerly from /api/events/:id/judge-ranking-analysis the
// moment the page loads on a Completed event, so chip tooltips have
// rank context on the FIRST hover (waiting for the JRA section to
// expand would mean the first few hovers fall back to identity-only).
//
// The full payload is also passed straight through to the
// JudgeRankingTable component as a prop, so opening the section is
// a zero-network-call expansion. Section UI stays v-if'd (mounts
// only on expand), the parent owns the data lifecycle.
const judgeRankingPayload = ref(null)
const judgeRankingExpanded = ref(false)
const judgeRankingLoadFailed = ref(false)
const perDiveRanks = computed(() => judgeRankingPayload.value?.per_dive_ranks || {})

async function loadJudgeRankingPayload() {
  if (!currentEventId.value || !isCompleted.value) return
  const seq = refreshSeq
  judgeRankingLoadFailed.value = false
  try {
    const res = await fetch(`/api/events/${currentEventId.value}/judge-ranking-analysis`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const payload = await res.json()
    if (seq === refreshSeq) judgeRankingPayload.value = payload
  } catch (err) {
    if (seq !== refreshSeq) return
    console.error('[Scoreboard JRA preload]', err.message)
    judgeRankingLoadFailed.value = true
  }
}

// Compose the judge tooltip line shown on every score chip.
// Mentions the click action explicitly so a viewer who's never
// followed the link knows why the chip is interactive.
//
// The optional opts.perDiveRank ({ rank, total_in_round }) adds a
// line like "Ranked this dive 2nd of 12 in round 1" between the
// identity line and the dropped/click-to-open lines, surfaced only
// when the event is Completed and the analysis payload is loaded
// (Live events don't have a stable rank yet).
function judgeTooltip(judge, opts = {}) {
  if (!judge) return uiText('Judge identity not available')
  const parts = []
  parts.push(`J${judge.judge_number} — ${judge.full_name}`)
  const where = []
  if (judge.country_code) where.push(judge.country_code)
  if (judge.club_code)    where.push(judge.club_code)
  else if (judge.club_name) where.push(judge.club_name)
  else if (judge.org_name) where.push(judge.org_name)
  if (where.length) parts[0] += ` · ${where.join(' · ')}`
  if (opts.perDiveRank && opts.perDiveRank.rank != null) {
    const round = opts.roundNumber
    const tail = round ? uiText(' in round {0}', round) : ''
    parts.push(
      uiText('Ranked this dive {0} of ', ordinal(opts.perDiveRank.rank))
      + `${opts.perDiveRank.total_in_round}${tail}`,
    )
  }
  if (opts.dropped) parts.push(uiText('Dropped by trim rule'))
  parts.push(uiText('Click to open judge analysis'))
  return parts.join('\n')
}

// Look up the per-dive rank for one chip. Returns null when the
// analysis data isn't loaded yet (Live event, or recap section
// not yet expanded) or the chip's judge/competitor/round can't
// be resolved.
function judgePerDiveRank(judge, competitorId, roundNumber) {
  if (!judge || !competitorId || roundNumber == null) return null
  const map = perDiveRanks.value
  if (!map) return null
  return map[`${judge.judge_id}:${competitorId}:${roundNumber}`] || null
}

// Wire the analysis payload into the parent state when the
// JudgeRankingTable component emits its `loaded` event. That
// payload's per_dive_ranks map then enhances every chip tooltip
// on the recap (without a second round-trip).
function onJudgeRankingLoaded(payload) {
  judgeRankingPayload.value = payload
  judgeRankingLoadFailed.value = false
}

// Map a chip's position in the rendered list back to its
// judge_number using the parallel `judge_numbers` array supplied by
// the API. Falls back to (i + 1) when judge_numbers is missing (e.g.
// cached responses pre-dating the rollout), works fine for the
// common case of a dense panel.
function judgeNumberAt(judgeNumbers, i) {
  if (Array.isArray(judgeNumbers) && judgeNumbers[i] != null) {
    return Number(judgeNumbers[i])
  }
  return i + 1
}

function judgeForIndex(judgeNumbers, i) {
  return panelByNumber.value.get(judgeNumberAt(judgeNumbers, i)) || null
}

// Map a chip's slot inside a synchro role group back to the
// real judge. groupedSynchroScoresForDisplay emits `scores`
// arrays in role order (Exec A → Exec B → Sync), but the
// underlying panel positions are fixed by the synchro panel size:
// 7/9 use 2/2 exec groups; 11 uses 3/3 exec groups. We re-derive
// the panel position from role + i.
function judgeForSynchro(historyRow, role, i) {
  const numJudges = currentEvent.value?.number_of_judges
  const groups = synchroJudgeGroups(numJudges)
  if (!groups) return null
  const judgeNumber = groups[role]?.[i]
  if (judgeNumber == null) return null
  return panelByNumber.value.get(judgeNumber) || null
}

const isCompleted = computed(() => currentEvent.value?.status === 'Completed')

const isTeamEvent = computed(() => archiveResults.value?.event?.event_type === 'team')

// Group the archive's flat dive list. For team events the group
// key is the team name (so the breakdown reads team-by-team with
// each member's dive listed inside). For individual / synchro
// events it stays per-diver as before.
const divesByDiver = computed(() => {
  if (!archiveResults.value) return []
  const teamMode = isTeamEvent.value
  const order = new Map()
  ;(archiveResults.value.standings || []).forEach((s, i) => order.set(s.full_name, i))
  // Tied totals share the place on the badge too (Art 4.1.5), as they do
  // in the standings table.
  const places = sharedRanks(archiveResults.value.standings || [])

  const grouped = new Map()
  for (const d of archiveResults.value.dives || []) {
    const key = teamMode ? (d.team_name || uiText('Unattached')) : d.full_name
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push(d)
  }
  for (const arr of grouped.values()) {
    arr.sort((a, b) => a.round_number - b.round_number)
  }
  return [...grouped.entries()]
    .sort((a, b) => (order.get(a[0]) ?? 999) - (order.get(b[0]) ?? 999))
    .map(([key, dives]) => {
      // Pull partner_id off the matching standings row (the archive
      // standings query exposes it for synchro events). Falls back
      // to scanning the dive rows if standings doesn't surface it
      // for some reason, partner_id from competitor_dive_lists
      // rides on every dive of that diver.
      const standRow = archiveResults.value.standings
        .find(s => s.full_name === key)
      // A team's chip and short code live on its standings row (the code
      // its divers share, migration 095); its dive rows are per member.
      return {
        name: key,
        country: teamMode ? (standRow?.country_code || null) : (dives[0]?.country_code || null),
        club: teamMode ? (standRow?.club_name || null) : (dives[0]?.club_name || null),
        partner: teamMode ? null : (dives[0]?.partner_name || null),
        partner_id: teamMode ? null : (standRow?.partner_id || dives.find(d => d.partner_id)?.partner_id || null),
        partner_country: teamMode ? null : (dives[0]?.partner_country || null),
        isTeam: teamMode,
        total: standRow?.total ?? null,
        rank: order.has(key) ? places[order.get(key)] : 0,
        dives,
      }
    })
})

// Heading for the medal table below. It groups by whatever the chips
// show (country, state or club code, per the meet's represent_as), so it
// should say which. A state championship gets a state table, named the
// way its country names its regions (province in Canada, home nation in
// the UK).
const REGION_LABELS = ['state', 'province', 'home_nation', 'region']
const medalTableHeading = computed(() => {
  const ev = archiveResults.value?.event || {}
  if (ev.represent_as === 'club') {
    return { title: t('scoreboard.medal_title_club'), column: t('scoreboard.medal_col_club') }
  }
  if (ev.represent_as === 'region') {
    const label = REGION_LABELS.includes(ev.region_label) ? ev.region_label : 'region'
    return { title: t(`scoreboard.medal_title_${label}`), column: t(`regions.label.${label}`) }
  }
  return { title: t('scoreboard.medal_title_country'), column: t('scoreboard.medal_col_country') }
})

// Medal table: counts gold/silver/bronze per country_code from the
// archive standings (team rows included since migration 095). Only
// renders when at least two distinct codes appear, the sign of an
// international meet or a state / club meet with more than one state or
// club in it. Sort by gold desc, silver desc, bronze desc, then total
// desc as tiebreaker, matches how WA + Olympics rank countries.
const countryMedalTable = computed(() => {
  if (!archiveResults.value) return null
  const standings = archiveResults.value.standings || []
  if (!standings.length) return null
  // Derive rank from the totals, the archive endpoint returns standings
  // already sorted by total descending but doesn't include a rank
  // column. Without this the medal table was rendering 0/0/0 for
  // every country because s.rank was always undefined. Tied totals
  // share a rank (World Aquatics practice: both divers on the same
  // total get gold), and subsequent ranks skip by the size of the
  // tied group (1, 1, 3). See src/lib/standings.js.
  const places = sharedRanks(standings)
  const byCountry = new Map()
  for (let i = 0; i < standings.length; i++) {
    const s = standings[i]
    const total = parseFloat(s.total) || 0
    const rank = places[i]
    const code = s.country_code || '—'
    if (!byCountry.has(code)) {
      byCountry.set(code, { code, gold: 0, silver: 0, bronze: 0, total_pts: 0 });
    }
    const row = byCountry.get(code)
    if (rank === 1) row.gold   += 1
    if (rank === 2) row.silver += 1
    if (rank === 3) row.bronze += 1
    row.total_pts += total
  }
  if (byCountry.size < 2) return null
  return [...byCountry.values()].sort((a, b) =>
    b.gold - a.gold || b.silver - a.silver || b.bronze - a.bronze || b.total_pts - a.total_pts
  )
})

const eventStats = computed(() => {
  if (!archiveResults.value) return null
  const dives = archiveResults.value.dives || []
  const standings = archiveResults.value.standings || []

  let highest = null
  let biggestDD = null
  let perfectTens = 0
  let totalRaw = 0
  let totalCount = 0

  for (const d of dives) {
    const total = parseFloat(d.total_dive_score)
    if (!Number.isNaN(total) && (!highest || total > highest.total)) {
      highest = {
        diver: d.full_name,
        round: d.round_number,
        code: [d.dive_code, d.position].filter(Boolean).join(''),
        total,
      }
    }
    const dd = parseFloat(d.dd)
    if (!Number.isNaN(dd) && (!biggestDD || dd > biggestDD.dd)) {
      biggestDD = {
        diver: d.full_name,
        round: d.round_number,
        code: [d.dive_code, d.position].filter(Boolean).join(''),
        dd,
      }
    }
    const scores = parseScores(d.judge_scores)
    perfectTens += scores.filter(s => s === 10).length
    totalRaw += scores.reduce((a, b) => a + b, 0)
    totalCount += scores.length
  }

  const avgJudgeScore = totalCount ? (totalRaw / totalCount) : null
  const margin = standings.length >= 2
    ? parseFloat(standings[0].total) - parseFloat(standings[1].total)
    : null

  return {
    highest,
    biggestDD,
    perfectTens,
    margin,
    avgJudgeScore,
    totalDives: dives.length,
    competitors: standings.length,
  }
})

// Hold state for the active event, set by Control Room via the
// meet_hold socket event. Surfaces a banner across the top of the
// page while in effect.
const isHeld = ref(false)
const holdReason = ref('')

function selectEvent(id, { pushUrl = true } = {}) {
  clearDisplayedResults()
  currentEventId.value = id
  expandedRound.value = null
  // Clear any stale active-diver state from a previous event so
  // the panel correctly shows "Waiting..." until the server
  // confirms the current performer for this event.
  activeDiver.value = null
  isHeld.value = false
  holdReason.value = ''
  // Reset the show-more pagination state so a freshly opened
  // event lands in the calmer 3-row preview rather than
  // inheriting a previous event's expanded view.
  historyShowAll.value = false
  upNextShowAll.value  = false
  payloadRecords.value = []
  liveRecords.value = []
  refreshData()
  // Pull the current active diver from the server, and the scores
  // already in for their dive. socket.io buffers the emit until the
  // connection is up, so this works whether the socket has already
  // connected or not.
  askActiveDiver(id)
  // Pull the current hold state too, covers the case where the page
  // loads after a hold has already been set.
  socket.emit('get_meet_hold', { event_id: id })
  // Reflect the selection in the URL so the meet is shareable
  // and back-button works. pushUrl=false avoids loops when this
  // is being driven *by* a URL change.
  if (pushUrl && route.params.eventId !== id) {
    router.push({ path: `/scoreboard/${id}` })
  }
}

function resetToEventPicker({ pushUrl = true } = {}) {
  clearDisplayedResults()
  currentEventId.value = null
  if (pushUrl && route.params.eventId) {
    router.push({ path: '/scoreboard' })
  }
  // Back on the list (breadcrumb or browser Back from a deep link).
  ensureListData()
}

// Live names may no longer be public. Clear before reloading so an offline
// tab or a delayed response can't keep showing the previous identities.
function clearDisplayedResults() {
  // Invalidate any in-flight refreshData so a late response can't
  // repopulate the panels we're about to clear, and the same for a
  // live-scores answer still on its way.
  refreshSeq++
  pendingAsk = null
  activeDiver.value = null
  historyItems.value = []
  standings.value = []
  upcoming.value = []
  leaderboardRounds.value = []
  expandedRound.value = null
  archiveResults.value = null
  payloadRecords.value = []
  liveRecords.value = []
  // Reset the judge-ranking section so opening a different event
  // doesn't leak stale ranks into the chip tooltips.
  judgeRankingPayload.value = null
  judgeRankingExpanded.value = false
  judgeRankingLoadFailed.value = false
}

// Drive the view from the URL. If someone deep-links to
// /scoreboard/<id> or hits Back/Forward, we sync state to match
// without reflecting back into the URL (which would loop).
watch(() => route.params.eventId, (newId) => {
  const id = newId || null
  if (id === currentEventId.value) return
  if (id) selectEvent(id, { pushUrl: false })
  else    resetToEventPicker({ pushUrl: false })
}, { immediate: false })

// Refresh when the current event's status flips. The events
// list arrives via cachedFetch (stale-while-revalidate); the
// initial selectEvent runs against whatever's in IndexedDB,
// which may still say Live for an event that's actually
// Completed by the time the page loads. When the fresh
// /api/archive response lands and rewrites currentEvent.status,
// re-fetch so the SPA swaps from the live broadcast layout into
// the recap (or vice versa) rather than staying on the cached
// view.
watch(() => currentEvent.value?.status, (status, prev) => {
  if (!currentEventId.value) return
  if (status && prev && status !== prev) {
    if (status === 'Completed') clearDisplayedResults()
    refreshData({ fresh: true })
  }
})

// Stale-response guard for refreshData. Rapid event switching (or a
// status flip mid-flight) can leave an older request's slower
// response landing after a newer one, without the guard it would
// overwrite the newer event's standings/history/archive panels.
// Each call takes a fresh token; writes after an await bail out if a
// newer call has already started.
let refreshSeq = 0

// The halves of a refresh, split out so a revalidation that lands later
// (cachedFetch's onUpdate) goes on screen the same way the first answer
// did. A null payload means the network didn't answer and nothing was
// cached. That empties the panel, unless `keep` says there's already a
// picture of this event on screen worth keeping.
function applyLeaderboard(leaderboard, keep) {
  if (!leaderboard && keep) return
  leaderboardRounds.value = leaderboard?.rounds || []
}
function applyArchive(archive, keep) {
  if (!archive && keep) return
  const a = archive || {}
  archiveResults.value = a
  standings.value = a.standings || []
  historyItems.value = []
  // Panel comes from the archive payload for completed events.
  eventPanel.value = a.panel || []
  payloadRecords.value = a.records || []
}
function applyScoreboard(scoreboard, keep) {
  if (!scoreboard && keep) return
  const b = scoreboard || {}
  historyItems.value = b.history || []
  standings.value = b.standings || []
  upcoming.value = b.upcoming || []
  // Panel comes from the scoreboard payload for live events.
  eventPanel.value = b.panel || []
  payloadRecords.value = b.records || []
}

// `fresh` is for the socket handlers. Something just changed this event's
// scores or its queue, so whatever the cache holds is from before that,
// and the cache would still have served it as current: a live copy counts
// as fresh for 5s, a recap for a day. A correction landing a couple of
// seconds after the last refresh never showed, and on a recap it never
// showed at all. So drop the cached copies and wait for the network, and
// if the network doesn't answer keep what's on screen rather than blank
// the board.
//
// Without `fresh` (picking an event, a reload) the cached copy paints
// first and the network's answer replaces it when it lands, so a recap
// opened from the cache still picks up a correction made while the page
// was closed.
async function refreshData({ fresh = false } = {}) {
  if (!currentEventId.value) return
  const eventId = currentEventId.value
  const seq = ++refreshSeq
  const current = () => seq === refreshSeq
  try {
    if (fresh) await invalidateEventScores(eventId)
    if (!current()) return
    const get = (url, maxAgeMs, apply) => auth.cachedApiFetch(url, {
      cache: { maxAgeMs, onUpdate: (data) => { if (current()) apply(data, true) } },
    })
    if (isCompleted.value) {
      // Completed events: 24h cache, the standings hardly ever move once
      // final. A correction after the fact comes through score_corrected.
      const [archiveRes, leaderboardRes] = await Promise.all([
        get(`/api/archive/${eventId}/results`, SCOREBOARD_ARCHIVE_TTL_MS, applyArchive),
        get(`/api/scoreboard/${eventId}/leaderboard`, SCOREBOARD_ARCHIVE_TTL_MS, applyLeaderboard),
      ])
      if (!current()) return
      applyArchive(archiveRes.data, fresh)
      applyLeaderboard(leaderboardRes.data, fresh)
      // Eager-fetch the JRA payload so per-chip tooltips have rank
      // context on first hover. The section UI itself stays v-if'd
      // (lazy mount), the data lifecycle lives on the parent now so
      // opening the section is a zero-network-call expansion.
      loadJudgeRankingPayload()
    } else {
      archiveResults.value = null
      // Live events don't have a stable Judge Ranking Analysis, so
      // clear any payload left over from a flip Completed → Live
      // (rare, but cheap to guard against anyway).
      judgeRankingPayload.value = null
      judgeRankingExpanded.value = false
      // Live events: 5s hard TTL, matches the server-side cache so a
      // spectator that just hit reload never sees data older than the
      // server would have served.
      const [scoreboardRes, leaderboardRes] = await Promise.all([
        get(`/api/scoreboard/${eventId}`, SCOREBOARD_LIVE_TTL_MS, applyScoreboard),
        get(`/api/scoreboard/${eventId}/leaderboard`, SCOREBOARD_LIVE_TTL_MS, applyLeaderboard),
      ])
      if (!current()) return
      applyScoreboard(scoreboardRes.data, fresh)
      applyLeaderboard(leaderboardRes.data, fresh)
    }
    if (expandedRound.value === null && leaderboardRounds.value.length) {
      expandedRound.value = leaderboardRounds.value[leaderboardRounds.value.length - 1].round_number
    }
  } catch (err) {
    console.error('Refresh error', err)
  }
}

// Live refresh. Standings, Completed Dives and Up Next only change when a
// dive completes or the operator moves on, and nobody else was telling
// this view to re-pull: a projector or overlay opened at the start of a
// meet showed its first snapshot all day. The socket handlers below call
// this at those moments. Debounced so a panel landing in a burst, or a
// score and the next diver arriving together, costs one fetch.
let refreshTimer = null
function scheduleRefresh(delayMs = 600) {
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    refreshData({ fresh: true })
  }, delayMs)
}
onUnmounted(() => {
  if (refreshTimer) clearTimeout(refreshTimer)
})

// Panel size for "has the dive completed". The archive list row has it;
// the Control Room's payload carries it too, for a deep link whose event
// isn't in that list.
const panelSize = computed(() =>
  Number(currentEvent.value?.number_of_judges) || Number(activeDiver.value?.number_of_judges) || 5,
)

// fmtDate imported from @/lib/format, single source of truth.


function movementClass(m) {
  if (m == null) return 'mv-new'
  if (m > 0) return 'mv-up'
  if (m < 0) return 'mv-down'
  return 'mv-flat'
}

function movementSymbol(m) {
  if (m == null) return '•'
  if (m > 0) return `▲${m}`
  if (m < 0) return `▼${Math.abs(m)}`
  return '–'
}

// Record chips. A dive that beat a standing club, state, national or
// continental record wears one small chip on its history card and its
// recap row (RecordChip.vue). There used to be record toasts in the
// top-right instead, pulled because they sat on the standings and went
// off for almost every dive; recordMarks.js has the filtering that keeps
// the chip from repeating that. The marks come with the scoreboard
// payload and then live off record_broken, kept apart so a refetch that
// raced the records transaction can't wipe a mark the socket already
// delivered. Not on the broadcast or overlay screens, which stay bare.
// (payloadRecords / liveRecords are declared up with archiveResults.)
const recordIndex = computed(() => indexRecordMarks(payloadRecords.value, liveRecords.value))
const showRecordChips = computed(() => !broadcastMode.value && !overlayMode.value)

function recordMarksFor(d) {
  if (!showRecordChips.value || !recordIndex.value.size) return null
  const marks = marksForDive(recordIndex.value, d)
  return marks.length ? marks : null
}

// The scores already stored for the dive on the board. The pills only ever
// came from score_received, so a board opened or reloaded mid-dive showed
// nothing for the judges already in, and with pills missing the panel
// never looked complete: no trim and no Dive Total until the next diver. A
// phone whose socket dropped for a few seconds lost the scores sent
// meanwhile the same way. So every time we ask who's up (opening an event,
// each reconnect) we ask with an ack, and the server answers with what it
// has stored for that dive (get_active_diver in routes/socket.js). A
// correction to that dive asks again too, see score_corrected below.
// `refresh: false` is for a caller that has just re-pulled the standings
// itself, so a full panel coming back doesn't cost a second fetch.
//
// What lands while the answer is on its way is newer than it. A score keeps
// its live value; a referee Failed or Cap is applied over the stored values
// as well (holding a held award again changes nothing); a re-dive means the
// answer may be the old panel, so it's thrown away. The judge screen's
// restoreDiveScores works the same way.
function askActiveDiver(eventId, { refresh = true } = {}) {
  const ask = { eventId, refresh, arrived: new Set(), call: null, redive: false }
  pendingAsk = ask
  socket.emit('get_active_diver', { event_id: eventId }, (reply) => {
    // a later ask, or a different event, has taken over
    if (pendingAsk !== ask) return
    pendingAsk = null
    restoreLiveScores(reply, ask)
  })
}

function isActiveDive(data) {
  const a = activeDiver.value
  return !!a && String(data?.competitor_id) === String(a.competitor_id)
    && Number(data?.round_number) === Number(a.round_number)
}

function restoreLiveScores(reply, ask) {
  if (!reply?.ok || !Array.isArray(reply.scores)) return
  if (ask.eventId !== currentEventId.value || ask.redive || !isActiveDive(reply)) return
  const byJudge = new Map()
  for (const s of reply.scores) {
    const stored = Number(s.score)
    byJudge.set(Number(s.judge_number), ask.call ? heldAward(stored, ask.call.call, ask.call.cap) : stored)
  }
  for (const p of liveJudgeScores.value) {
    if (ask.arrived.has(p.judge_number)) byJudge.set(p.judge_number, p.value)
  }
  liveJudgeScores.value = [...byJudge]
    .map(([judge_number, value]) => ({ value, judge_number }))
    .sort((a, b) => a.judge_number - b.judge_number)
  // A full panel means the dive has its total, same as the live path.
  if (ask.refresh && liveJudgeScores.value.length >= panelSize.value) scheduleRefresh()
}

// All listeners below go through useSocketEvent so they're torn
// down with the view rather than relying on the spectator pool's
// refcount happening to hit zero.
useSocketEvent(socket, 'state_update', data => {
  // Ignore broadcasts until the user has picked an event, and
  // ignore broadcasts for events other than the current one. This
  // prevents stale state from another event leaking into the
  // panel before the user has picked anything.
  if (!currentEventId.value) return
  if (data.event_id !== currentEventId.value) return
  // Clear the per-judge live pills when the active diver/round
  // changes, the new diver hasn't been scored yet and the old
  // diver's pills would visually carry over otherwise.
  const sameDive = activeDiver.value
    && activeDiver.value.competitor_id === data.competitor_id
    && Number(activeDiver.value.round_number) === Number(data.round_number)
  if (!sameDive) liveJudgeScores.value = []
  // A payload persisted before the Control Room sent diverName / diveCode
  // can still be replayed, fill those from the raw roster row.
  activeDiver.value = normaliseActiveDiver(data)
  // A new diver up means Up Next moved on, re-pull it.
  if (!sameDive) scheduleRefresh()
})

// Per-judge live score updates. Each judge's submit_score is
// broadcast as score_received to every subscriber on the event
// room. We collect them in judge_number order so the SPA's
// inline-under-active-diver display can show the lights coming
// in one at a time and (once the panel is full) shade the high
// + low as dropped under World Aquatics trim rules.
useSocketEvent(socket, 'score_received', data => {
  // Invalidate the client-side scoreboard cache for this event the
  // moment a new score commits. Without this, the 5s SWR TTL would
  // let a freshly-reloaded spectator see standings that lag by up
  // to one scoreboard tick.
  if (data?.event_id) invalidateEventScores(data.event_id)
  if (!currentEventId.value) return
  if (data.event_id !== currentEventId.value) return
  // A score for some other dive (no live diver known here, say, because
  // the operator is offline) still changes the standings. Nothing to pill,
  // so just re-pull, a bit lazier than a completed panel.
  if (!activeDiver.value
      || data.competitor_id !== activeDiver.value.competitor_id
      || Number(data.round_number) !== Number(activeDiver.value.round_number)) {
    scheduleRefresh(2000)
    return
  }
  // Same judge resubmitting (rare, referee correction path)
  // overwrites their pill rather than adding a 6th.
  const idx = liveJudgeScores.value.findIndex(s => s.judge_number === data.judge_number)
  const next = { value: Number(data.score), judge_number: data.judge_number }
  if (idx >= 0) liveJudgeScores.value[idx] = next
  else liveJudgeScores.value = [...liveJudgeScores.value, next]
  liveJudgeScores.value.sort((a, b) => a.judge_number - b.judge_number)
  // newer than the stored copy we may be waiting for
  pendingAsk?.arrived.add(data.judge_number)
  // The panel's complete, so the dive has a total: standings and
  // Completed Dives both change.
  if (liveJudgeScores.value.length >= panelSize.value) scheduleRefresh()
})

// A re-dive throws the panel's scores out until the judges score again, so
// the pills (and any dive total they'd added up to) go too.
useSocketEvent(socket, 'referee_action_redive', (data) => {
  if (!currentEventId.value || data?.event_id !== currentEventId.value) return
  if (isActiveDive(data)) {
    liveJudgeScores.value = []
    if (pendingAsk) pendingAsk.redive = true
  }
  scheduleRefresh()
})

// A Failed or Cap call changes awards the pills are already showing. The
// server has rewritten the stored scores, holds any award still to come to
// the call, and follows up with score_corrected for the standings, but
// nothing re-sends the pills: they kept the old awards and dive total
// until the next diver. Hold them to the call here, which puts the dive
// total where the rules have it (0 for a failed dive, WA 8.6.6; nothing
// above the declared maximum for a cap, WA 8.4.7).
function applyRefereeCallToPills(data, call) {
  if (!currentEventId.value || data?.event_id !== currentEventId.value) return
  if (!isActiveDive(data)) return
  liveJudgeScores.value = liveJudgeScores.value.map((s) => ({ ...s, value: heldAward(s.value, call, data.cap_value) }))
  if (pendingAsk) pendingAsk.call = { call, cap: data.cap_value }
}
useSocketEvent(socket, 'referee_action_failed', (data) => applyRefereeCallToPills(data, 'failed'))
useSocketEvent(socket, 'referee_action_cap', (data) => applyRefereeCallToPills(data, 'cap'))

// Live -> Completed (or back) flips this page between the live board and
// the recap. The server tells every socket, and the /api/archive list this
// page took its statuses from was loaded once, so patch the row: the
// currentEvent.status watcher above does the re-pull.
useSocketEvent(socket, 'event_status_changed', (data) => {
  if (!data?.event_id || !data.to) return
  const ev = events.value.find(e => String(e.id) === String(data.event_id))
  if (ev) ev.status = data.to
  else if (String(data.event_id) === String(currentEventId.value)) scheduleRefresh()
})

// On (re)connect, re-request the current active diver if an
// event is already selected. Covers the case where the socket
// drops mid-session and the in-memory state was unchanged on
// the server but our local state went stale. The answer brings back the
// scores sent while we were away, too.
//
// Anything else broadcast meanwhile (a correction, a dive announced) is
// lost as well, so a reconnect also re-pulls the standings. Not on the
// first connect of a fresh page, selectEvent has just fetched them; the
// pooled socket may already be up when this view mounts, and then every
// connect we see is a reconnect.
let connectedBefore = !!socket.connected
useSocketEvent(socket, 'connect', () => {
  const reconnect = connectedBefore
  connectedBefore = true
  if (currentEventId.value) {
    askActiveDiver(currentEventId.value)
    socket.emit('get_meet_hold',    { event_id: currentEventId.value })
    if (reconnect) scheduleRefresh()
  }
})

// Hold-state propagation. The Control Room dispatches meet_hold
// + meet_resume; we set a banner accordingly. Per-event check so
// a hold on a different meet doesn't bleed into this scoreboard.
useSocketEvent(socket, 'meet_held', (data) => {
  if (data.event_id !== currentEventId.value) return
  isHeld.value = true
  holdReason.value = data.reason || ''
})
useSocketEvent(socket, 'meet_resumed', (data) => {
  if (data.event_id !== currentEventId.value) return
  isHeld.value = false
  holdReason.value = ''
})

// Any change to scores already in (a correction from the Control Room,
// a resolved conflict, a referee Failed or Cap) ends in score_corrected:
// re-pull so totals reflect it. Fresh, or a correction made within a few
// seconds of the last refresh (or at all, once the recap is showing) got
// the cached numbers back.
//
// The Control Room's History has a dive as soon as its panel is in, while
// the diver is still up here, so the correction is often to the dive under
// the performer. Its pills (and the trim and Dive Total off them) kept the
// old value until the next diver, so ask for the stored panel again. The
// payload has no judge number to patch one pill with. After a referee call
// the stored values are already held to it, so asking again changes nothing.
useSocketEvent(socket, 'score_corrected', (data) => {
  if (data?.event_id) invalidateEventScores(data.event_id)
  if (data?.event_id !== currentEventId.value) return
  refreshData({ fresh: true })
  // standings were just re-pulled, the answer needn't do it again
  if (isActiveDive(data)) askActiveDiver(currentEventId.value, { refresh: false })
})

useSocketEvent(socket, 'result_visibility_changed', data => {
  if (!currentEventId.value || data?.event_id !== currentEventId.value) return
  clearDisplayedResults()
  if (!isCompleted.value) askActiveDiver(currentEventId.value, { refresh: false })
  refreshData({ fresh: true })
})

useSocketEvent(socket, 'final_score_announced', () => {
  // Was a 4-second fullscreen overlay. The audience now sees
  // the dive total inline under the active-diver block (computed
  // from the score_received pills × DD), so just trigger a
  // standings refresh and let the inline UI carry the spotlight.
  refreshData({ fresh: true })
})

useSocketEvent(socket, 'record_broken', (data) => {
  // The server dropped its cached payload when the record landed; drop
  // ours too so a reload in the next few seconds still shows the chip.
  if (data?.event_id) invalidateEventScores(data.event_id)
  if (!currentEventId.value || data?.event_id !== currentEventId.value) return
  // Whoever held this book before doesn't any more, chip or not: take
  // their mark off both lists, not just add the new one.
  payloadRecords.value = withoutBook(payloadRecords.value, data)
  liveRecords.value = withoutBook(liveRecords.value, data)
  if (!isChipMark(data)) return
  liveRecords.value = [...liveRecords.value, data]
})

// rankClass + ordinal imported from @/lib/format, single source of
// truth for the podium classes and the "Currently Nth" line.

// Per-judge pills for the current active diver. livePanel (in
// useScoreTrim, next to the trim the completed dives use) gives one slot
// per panel seat, ALWAYS, so the row's height stays put from the moment a
// diver is up instead of jumping when the first score lands. Each score
// sits in its own judge's seat (it used to be the Nth arrival in slot N,
// under judge N's name and link), and the trim and dive total only appear
// once the whole panel is in, with the grouped synchro trim and x0.6 where
// that applies.
const livePanelState = computed(() => livePanel(
  liveJudgeScores.value,
  panelSize.value,
  currentEvent.value?.event_type || activeDiver.value?.event_type,
  activeDiver.value?.dd,
))
const liveJudgeSlots = computed(() => livePanelState.value.slots)
const liveDiveTotal = computed(() => livePanelState.value.total)

// Where a performer sits in the current standings: by competitor id
// (standings rows carry it), by name for a row that doesn't. -1 when
// they're not in it yet.
function standingsIndexFor(subject) {
  if (!subject) return -1
  const id = subject.competitor_id
  if (id) {
    const byId = standings.value.findIndex(s => s.competitor_id && String(s.competitor_id) === String(id))
    if (byId >= 0) return byId
  }
  const name = subject.full_name || subject.diverName
  return name ? standings.value.findIndex(s => s.full_name === name) : -1
}

// The active diver's place in the current standings, or null if we
// can't find them (e.g. before the first refresh). A tie shares the
// place (Art 4.1.5), the same number the standings panel beside it shows.
const activeDiverRank = computed(() => {
  if (!activeDiver.value || !standings.value.length) return null
  return placeOf(standings.value, standingsIndexFor(activeDiver.value))
})

// Catch-up projection: mirrors the Control Room indicator. For the
// active diver, computes:
//   * gap to leader (or to runner-up if leading)
//   * average dive total they need across remaining dives
//   * average judge score per kept score those dives need
// The dives left, and the DD they average, come from the diver's rows
// in Up Next (src/lib/catchUp.js); the dive on the board stands in for
// the DD when those rows don't carry one. Catch-up
// table mirrors the Control Room, surfaces the average judge score
// needed across the remaining dives to reach 1st / 2nd / 3rd, with
// "not possible" for targets that even straight 10s wouldn't catch.
function pairLabel(row) {
  if (!row) return ''
  if (row.partner_name) return `${row.full_name} & ${row.partner_name}`
  return row.full_name || ''
}

function panelMultiplier(numJudges, isSynchro) {
  // Synchro points are (kept grouped score sum) × DD × 0.6.
  // If every judge scored X, the effective multiplier is the
  // number of kept grouped scores × 0.6. This keeps the catch-up
  // projection aligned with calc_synchro_dive_points for 7/9/11.
  if (isSynchro) {
    const groups = synchroJudgeGroups(numJudges)
    if (!groups) return Math.max(1, (parseInt(numJudges) || 5) * 0.6)
    const kept = Object.entries(groups).reduce((sum, [role, judges]) => {
      const drop = synchroGroupDropCount(role, parseInt(numJudges) || 0)
      return sum + Math.max(0, judges.length - drop * 2)
    }, 0)
    return Math.max(1, kept * 0.6)
  }
  const drop = trimCount(numJudges)
  return Math.max(1, (parseInt(numJudges) || 5) - 2 * drop)
}

const activeProjection = computed(() => {
  // Subject: the diver the projection table is computed FOR. We use
  // the active diver when one is on the board, and fall back to the
  // on-deck (next-up) performer otherwise so the catch-up table
  // stays visible BEFORE the diver is officially on the board too.
  // Same shape covers both: round_number, dd, full_name / diverName
  // all come through on each.
  const subject = activeDiver.value
    || (centrePerformer.value?.kind === 'next' ? centrePerformer.value : null)
  if (!subject || !standings.value.length) return null
  const target = subject.full_name || subject.diverName
  if (!target) return null
  const idx = standingsIndexFor(subject)
  const leader = standings.value[0]
  if (!leader) return null
  const totalRounds = parseInt(currentEvent.value?.total_rounds) || 0
  const numJudges   = parseInt(currentEvent.value?.number_of_judges) || 5
  const isSynchro   = currentEvent.value?.event_type === 'synchro_pair'
  const ddProxy     = parseFloat(subject.dd) || null
  const mult = panelMultiplier(numJudges, isSynchro)

  // What someone still has to dive. Their unscored rows in Up Next come
  // with the standings, so a dive whose points are already in the
  // standings isn't counted again (it was, "1 dive left" after the event's
  // last dive). With no id to match on, fall back to counting rounds from
  // the one on the board, and null when even that's unknown.
  function leftFor(row) {
    const queued = divesLeft(upcoming.value, row?.competitor_id)
    if (queued) return { dives: queued.count, dd: queued.avgDd || ddProxy, mult }
    const dives = totalRounds
      ? Math.max(0, totalRounds - (parseInt(subject.round_number) || 1) + 1)
      : null
    return { dives, dd: ddProxy, mult }
  }

  if (idx === -1) {
    return {
      kind: 'pre',
      activeName: target,
      leaderName: pairLabel(leader),
      leaderTotal: Number(leader.total || 0),
    }
  }

  const me = standings.value[idx]
  const myTotal = Number(me.total || 0)
  const myLabel = pairLabel(me)

  if (idx === 0) {
    const second = standings.value[1]
    if (!second) return { kind: 'unopposed', activeName: myLabel }
    const gap = myTotal - Number(second.total || 0)
    // What the runner-up needs, over the dives the runner-up has left.
    const theirs = leftFor(second)
    const { score, possible } = scoreToClose(gap, theirs)
    return {
      kind: 'lead',
      activeName: myLabel,
      runnerUp: pairLabel(second),
      gap, remaining: theirs.dives,
      avgJudge: score, possible,
    }
  }

  // Chase: build a row for each podium rank above the active
  // diver (max 1st / 2nd / 3rd). Beyond #3 the panel gets dense
  // and the spectator-facing scoreboard is supposed to skim, not
  // read deeply. Once they've nothing left to dive there's nothing
  // to chase, so no rows, just the place they're in.
  const mine = leftFor(subject)
  const remaining = mine.dives
  const targets = []
  for (const r of [0, 1, 2].filter(r => r < idx && remaining !== 0)) {
    const opponent = standings.value[r]
    const gap = Number(opponent.total || 0) - myTotal
    const { score, possible } = scoreToClose(gap, mine)
    targets.push({
      rank: placeOf(standings.value, r),
      name: pairLabel(opponent),
      gap,
      avgJudge: score,
      possible,
    })
  }
  return {
    kind: 'chase',
    activeName: myLabel,
    currentRank: placeOf(standings.value, idx),
    remaining,
    targets,
  }
})

function parseScores(judgeArray) {
  if (!judgeArray) return []
  return judgeArray.split(',').map(s => parseFloat(s))
}

onMounted(async () => {
  loadingList.value = true
  meetsFromCache.value = false
  const listMode = !route.params.eventId
  if (listMode) listDataRequested = true
  try {
    // Stale-while-revalidate via IndexedDB. Spectators landing on
    // /scoreboard get an instant render from cache (if they've
    // visited before) and the network refresh updates the list when
    // it lands. Works offline for browsing past meets too, only live
    // state stays unavailable. Detail mode needs this list too, it's
    // where currentEvent resolves from.
    const [evs, cls] = await Promise.all([
      auth.cachedApiFetch('/api/archive', {
        cache: { onUpdate(fresh) {
          if (Array.isArray(fresh)) { events.value = fresh; meetsFromCache.value = false }
        } },
      }),
      listMode ? fetchClubs() : null,
    ])
    if (Array.isArray(evs.data)) {
      events.value = evs.data
      meetsFromCache.value = evs.fromCache
    }
    if (Array.isArray(cls?.data)) {
      clubsList.value = cls.data
    }
    if (listMode) fetchArchiveStats()
  } finally {
    loadingList.value = false
  }
  // Bootstrap from a deep-link URL (e.g. /scoreboard/<id>) once
  // the events list has loaded, so currentEvent resolves.
  const initial = route.params.eventId
  if (initial) selectEvent(initial, { pushUrl: false })
})
</script>

<template>
  <div class="sb-layout"
       :class="{ 'broadcast-mode': broadcastMode, 'public-layout': !auth.isLoggedIn && !broadcastMode && !overlayMode, ...overlayClasses(overlay) }"
       :style="overlayMode ? { background: overlayBg } : null">
    <!-- Floating exit button when in broadcast mode: small,
         positioned in the corner, nearly invisible until hover. Lets
         an operator drop back into the normal layout without
         retyping the URL. -->
    <RouterLink
      v-if="broadcastMode && currentEventId"
      :to="`/scoreboard/${currentEventId}`"
      class="broadcast-exit"
      v-tip.fixed="$msg('Exit broadcast mode')"
    >✕</RouterLink>
    <!-- Sponsor rotation tile. Only rendered when the current event
         is part of a meet (event.meet_id is set), the component
         itself no-ops if the meet has no logos. Suppressed on the
         recap (isCompleted) since sponsor branding on a results page
         reads as gauche. The 'overlay' placement strips the backplate
         so OBS chroma keying composites cleanly. -->
    <SponsorRotation
      v-if="currentEvent && currentEvent.meet_id && !isCompleted"
      :meet-id="currentEvent.meet_id"
      :placement="overlayMode ? 'overlay' : 'corner'"
    />
    <!-- Connection banner: visible whenever the spectator socket has
         dropped. Live event watchers won't see new dives until
         reconnect, so it's worth surfacing. -->
    <div v-if="!socket.isConnected.value && currentEventId && !isCompleted" class="conn-banner">
      <span class="conn-dot"></span>
      {{ $msg('Reconnecting to live feed…') }}
    </div>

    <!-- Meet-hold banner: surfaces when the Control Room has paused
         the meet (video review, judge consultation, technical
         issue). Visible across all spectator devices so the
         audience knows why nothing's happening. -->
    <div v-if="isHeld && currentEventId" class="hold-banner">
      <span class="hold-pulse">{{ $msg('⏸ MEET ON HOLD') }}</span>
      <span v-if="holdReason" class="hold-reason">{{ holdReason }}</span>
    </div>
    <!-- Header: adapts to list mode (browsing) vs detail mode (a
         single event selected). The detail header doubles as a
         breadcrumb so the user can jump back to the list. Hidden
         entirely in broadcast mode so a venue projector shows only
         the live scoring content. -->
    <div v-if="!broadcastMode && !deepLinkPending" class="sb-header">
      <template v-if="!currentEventId">
        <div class="header-left">
          <span v-if="!auth.isLoggedIn" class="sb-page-title">{{ $msg('Scoreboard &amp; Results') }}</span>
          <span v-if="events.length" class="sb-page-sub">
            <span v-if="liveEvents.length" class="sb-page-sub-live">{{ liveEvents.length }} {{ $msg('live now') }}</span>
            <span v-if="liveEvents.length && upcomingEvents.length"> · </span>
            <span v-if="upcomingEvents.length" class="sb-page-sub-upcoming">{{ upcomingEvents.length }} {{ $msg('upcoming') }}</span>
            <template v-if="liveEvents.length || upcomingEvents.length"> · </template>
            <!-- wrapped in a span so it picks up the same bidi isolation as
                 its siblings; as a bare text node Arabic rendered it as
                 "completed 19" -->
            <span class="sb-page-sub-completed">{{ completedEvents.length.toLocaleString() }} {{ $msg('completed') }}</span><template v-if="archiveTotal"> · <RouterLink to="/results-archive" class="sb-page-sub-archive">{{ archiveTotal.toLocaleString() }} {{ $msg('archived') }}</RouterLink></template>
          </span>
        </div>
      </template>
      <template v-else>
        <div class="header-left">
          <nav class="sb-crumbs" :aria-label="$msg('Breadcrumb')">
            <button @click="resetToEventPicker" class="sb-crumb-link" type="button">{{ $msg('All Meets') }}</button>
            <template v-if="currentEvent?.meet_id">
              <span class="sb-crumb-sep" aria-hidden="true">›</span>
              <RouterLink :to="`/meet/${currentEvent.meet_id}`" class="sb-crumb-link sb-crumb-meet">{{ currentEvent.meet_name }}</RouterLink>
            </template>
            <span class="sb-crumb-sep" aria-hidden="true">›</span>
            <span class="sb-crumb-current">{{ currentEvent?.name || (isCompleted ? $msg('Event Recap') : $msg('Broadcast Feed')) }}</span>
          </nav>
          <!-- Only a Live event gets the red badge. The meets list links to
               upcoming events too, and an early spectator was told the
               event was live next to "Waiting...". Anything else (an
               event missing from the list, say) gets no badge at all. -->
          <div v-if="isCompleted" class="status-badge done-badge">{{ $t('scoreboard.status_completed') }}</div>
          <div v-else-if="currentEvent?.status === 'Live'" class="status-badge live-badge">{{ $t('scoreboard.status_live') }}</div>
          <div v-else-if="currentEvent?.status === 'Upcoming'" class="status-badge upcoming-badge">{{ $t('scoreboard.status_upcoming') }}</div>
        </div>
      </template>
      <div style="display:flex;gap:0.4rem;align-items:center;flex-wrap:wrap">
        <button v-if="native" class="btn btn-ghost btn-sm" type="button" @click="shareResultLink"><Share2 :size="18" aria-hidden="true" />{{ $msg('Share') }}</button>
        <!-- Results Archive: historical results mined from DiveRecorder.
             Shown while browsing (list mode) so the archive is
             reachable from the public Scoreboard. -->
        <RouterLink
          v-if="!currentEventId"
          to="/results-archive"
          class="btn btn-ghost btn-sm"
          v-tip.fixed="$msg('Browse historical results imported from DiveRecorder')"
        >{{ $msg('📚 DR Results Archive') }}</RouterLink>
        <!-- Broadcast / kiosk mode toggle. Visible only when an
             event is selected; flips into a chromeless layout
             suitable for a venue projector. -->
        <RouterLink
          v-if="currentEventId && !isCompleted"
          :to="`/scoreboard/${currentEventId}/broadcast`"
          class="btn btn-ghost btn-sm"
          v-tip.fixed="$msg('Open in broadcast / kiosk mode (no page chrome)')"
        >📺 {{ $t('scoreboard.broadcast') }}</RouterLink>
        <a
          v-if="currentEventId && !isCompleted"
          :href="`/scoreboard/${currentEventId}?overlay=1`"
          target="_blank" rel="noopener"
          class="btn btn-ghost btn-sm"
          v-tip.fixed="$msg('Open the chroma-key overlay (for OBS / streaming). Append &amp;bg=ff00ff for a magenta key colour.')"
        >🎬 {{ $t('scoreboard.stream_overlay') }}</a>
        <RouterLink v-if="!auth.isLoggedIn" to="/" class="btn btn-ghost btn-sm">{{ $msg('Home') }}</RouterLink>
      </div>
    </div>

    <!-- =========================================================
         LIST MODE: no event selected. Browses every Live and
         Completed meet with the same filter controls the old
         ArchiveView used. The whole list-mode surface (cache
         banner, LIVE strip, filter cluster, results) lives in the
         MeetsBrowser component; the parent just supplies the master
         event list + filter source data and listens for a
         selection.
         ========================================================= -->
    <!-- A deep link (/scoreboard/:id, its /broadcast, an OBS overlay)
         waits here for /api/archive before selectEvent can run. That used
         to be the meets list, which an overlay or a venue projector then
         flashed on air at every load. Blank on those screens, a quiet
         Loading on the ordinary one. -->
    <div v-if="deepLinkPending" class="sb-deeplink-pending" aria-busy="true">
      <span v-if="!broadcastMode && !overlayMode">{{ $t('common.loading') }}</span>
    </div>
    <MeetsBrowser
      v-else-if="!currentEventId"
      :events="events"
      :live-events="liveEvents"
      :upcoming-events="upcomingEvents"
      :meets-from-cache="meetsFromCache"
      :loading-list="loadingList"
      :clubs-list="clubsList"
      :countries="countries"
      :years="years"
      :heights="heights"
      @select="selectEvent"
    />

    <!-- Body: Live broadcast layout (only when an event is selected and
         it's not completed). The completed branch is handled by the
         <div class="sb-completed"> below. -->
    <div class="sb-body" v-else-if="!isCompleted">
      <!-- Left: History -->
      <!-- sb-col-history: named so ?overlay=minimal can drop it -->
      <div class="sb-col sb-col-history">
        <div class="col-head">{{ $msg('Completed Dives') }}</div>
        <div class="col-body">
          <p v-if="!historyItems.length" style="color:var(--text-3);font-size:12px;text-align:center;padding:2rem">{{ $msg('No scores yet') }}</p>
          <!-- Preview cards (always visible) + toggle button + rest cards
               (visible when expanded), wrapped in a single v-for over
               either the preview or the full list, with the toggle
               injected after the (HISTORY_PREVIEW_COUNT)th card. Keeps
               the toggle anchored at a fixed visual position; clicking
               drops the rest of the list down BELOW the button. -->
          <template v-for="(h, idx) in (historyShowAll ? historyItems : historyPreview)"
                    :key="`${h.competitor_id}-${h.round_number}`">
          <div class="hist-card">
            <div class="hist-round">{{ $msg('Round') }} {{ h.round_number }}{{ currentEvent?.total_rounds ? ` / ${currentEvent.total_rounds}` : '' }}</div>
            <!-- Shared identity block, same source of truth as the
                 Control Room. Lead + synchro partner stack
                 equal-weight, team / club secondary line for
                 non-synchro rows, country / team / club chip top-
                 right alongside the dive total. -->
            <DiverIdentity
              :row="h"
              :competitor-id="h.competitor_id"
              :partner-id="h.partner_id"
              link-profiles
              variant="split"
              class="hist-identity">
              <template #trailing>
                <div class="hist-total">{{ parseFloat(h.total_dive_score).toFixed(1) }}</div>
              </template>
            </DiverIdentity>
            <!-- Dive header: code + DD + description in a single
                 row. Mirrors the Control Room's history card so
                 the audience and the operator see the same shape. -->
            <div class="hist-dive-line">
              <span class="hist-code">{{ h.dive_code ? `${h.dive_code}${h.position || ''}` : '—' }}</span>
              <span v-if="h.dd != null" class="hist-dd">DD {{ parseFloat(h.dd).toFixed(1) }}</span>
              <RecordChip v-if="recordMarksFor(h)" :marks="recordMarksFor(h)" />
              <span v-if="h.description" class="hist-desc">{{ diveDescription(h) }}</span>
            </div>
            <div v-if="h.judge_array" class="hist-scores">
              <template v-if="currentEvent?.event_type === 'synchro_pair'">
                <div v-for="g in (groupedSynchroScoresForDisplay(h.judge_array, currentEvent.number_of_judges) || [])"
                     :key="g.role"
                     :class="['judge-group', `judge-group-${g.role}`]">
                  <span class="judge-group-label">{{ g.label }}</span>
                  <!-- Synchro: each score's judge_number is the
                       N-th member of the role-specific subpanel
                       (Exec A / Exec B / Sync). g.scores is in
                       judge_number order within the role, so we
                       map back via groupedSynchroScoresForDisplay
                       providing the original judge_numbers. The
                       chip's "right" judge_number lives in the
                       parent dive row's judge_numbers array; we
                       index into it by the chip's overall position
                       (computed from role + slot). -->
                  <template v-for="(j, si) in g.scores" :key="si">
                    <RouterLink v-if="judgeForSynchro(h, g.role, si)"
                          :to="`/judge-profile/${judgeForSynchro(h, g.role, si).judge_id}`"
                          :class="['j-score', 'j-link', `j-${j.category}`, j.dropped ? 'j-dropped' : '']"
                          v-tip="judgeTooltip(judgeForSynchro(h, g.role, si), { dropped: j.dropped })">
                      {{ j.value.toFixed(1) }}
                    </RouterLink>
                    <span v-else
                          :class="['j-score', `j-${j.category}`, j.dropped ? 'j-dropped' : '']"
                          v-tip="j.dropped ? $msg('Dropped by trim rule') : $msg('Judge identity not available')">
                      {{ j.value.toFixed(1) }}
                    </span>
                  </template>
                </div>
              </template>
              <template v-else>
                <template v-for="(j, si) in annotatedScores(h.judge_array, currentEvent?.number_of_judges)" :key="si">
                  <RouterLink v-if="judgeForIndex(h.judge_numbers, si)"
                        :to="`/judge-profile/${judgeForIndex(h.judge_numbers, si).judge_id}`"
                        :class="['j-score', 'j-link', `j-${j.category}`, j.dropped ? 'j-dropped' : '']"
                        v-tip="judgeTooltip(judgeForIndex(h.judge_numbers, si), { dropped: j.dropped })">
                    {{ j.value.toFixed(1) }}
                  </RouterLink>
                  <span v-else
                        :class="['j-score', `j-${j.category}`, j.dropped ? 'j-dropped' : '']"
                        v-tip="j.dropped ? $msg('Dropped by trim rule') : $msg('Judge identity not available')">
                    {{ j.value.toFixed(1) }}
                  </span>
                </template>
              </template>
            </div>
          </div>
          <!-- Toggle button rendered INSIDE the v-for after the
               last preview card. Stays at a fixed position when
               clicked: expanding renders the rest of the list
               BELOW the button, not above it. -->
          <button
            v-if="idx === HISTORY_PREVIEW_COUNT - 1
                  && historyItems.length > HISTORY_PREVIEW_COUNT"
            class="hist-toggle"
            @click="historyShowAll = !historyShowAll"
          >
            {{ historyShowAll
                ? $msg('Show fewer ↑')
                : $msg('Show {0} more ↓', historyItems.length - HISTORY_PREVIEW_COUNT) }}
          </button>
          </template>
        </div>
      </div>

      <!-- Centre: Active diver. The list of meets is now the page's
           landing state, so we no longer render a separate picker
           here, by the time we render this branch, currentEventId is
           guaranteed to be set. -->
      <div class="sb-col active-centre">
        <div style="width:100%;text-align:center">
          <div v-if="centrePerformer?.round_number" class="sb-round-pill">
            {{ $msg('Round') }} {{ centrePerformer.round_number }}<span v-if="currentEvent?.total_rounds"> / {{ currentEvent.total_rounds }}</span>
          </div>
          <!-- Label flips between live ("Current Performer") and on-deck
               ("On Deck / Up Next") so the audience knows whether the
               named diver is actively performing or just queued. -->
          <div class="sb-label">
            <template v-if="centrePerformer?.kind === 'active'">{{ $msg('Current Performer') }}</template>
            <template v-else-if="centrePerformer?.kind === 'next'">{{ $msg('On Deck — Up Next') }}</template>
            <template v-else>{{ $msg('Current Performer') }}</template>
          </div>
          <div :class="['sb-name', centrePerformer?.kind === 'next' ? 'sb-name-next' : '']"
               :style="{ opacity: centrePerformer ? (centrePerformer.kind === 'next' ? '0.7' : '1') : '0.2' }">
            <template v-if="centrePerformer?.partner_name">
              <RouterLink v-if="hasResultProfile(centrePerformer?.competitor_id)" :to="`/profile/${centrePerformer.competitor_id}`" class="diver-link">{{ centrePerformer.diverName }}</RouterLink>
              <template v-else>{{ centrePerformer.diverName }}</template>
              <span class="sb-name-amp">&amp;</span>
              <RouterLink v-if="hasResultProfile(centrePerformer?.partner_id)" :to="`/profile/${centrePerformer.partner_id}`" class="diver-link">{{ centrePerformer.partner_name }}</RouterLink>
              <template v-else>{{ centrePerformer.partner_name }}</template>
            </template>
            <template v-else>
              <RouterLink v-if="hasResultProfile(centrePerformer?.competitor_id)" :to="`/profile/${centrePerformer.competitor_id}`" class="diver-link">{{ centrePerformer.diverName }}</RouterLink>
              <template v-else>{{ centrePerformer?.diverName || $msg('Waiting...') }}</template>
            </template>
          </div>
          <div v-if="centrePerformer?.country_code || centrePerformer?.club_name || centrePerformer?.team_name"
               class="sb-country-line" :style="{ opacity: centrePerformer ? (centrePerformer.kind === 'next' ? '0.7' : '1') : '0.2' }">
            <span v-if="centrePerformer.country_code">{{ centrePerformer.country_code }}</span>
            <span v-if="centrePerformer.team_name" class="sb-team-line">{{ centrePerformer.team_name }}</span>
            <span v-if="centrePerformer.club_name && !centrePerformer.team_name" class="sb-club-line">{{ centrePerformer.club_name }}</span>
          </div>
          <!-- Dive code · DD · description on a single row.
               Was previously two rows (badges + a separate
               .sb-desc beneath); collapsed to one to save a
               row of vertical space and to keep the centre
               column tighter. -->
          <div class="sb-badges" :style="{ opacity: centrePerformer ? (centrePerformer.kind === 'next' ? '0.7' : '1') : '0.2' }">
            <div class="sb-code">{{ centrePerformer?.diveCode || '—' }}</div>
            <div class="sb-dd">{{ centrePerformer?.dd ? `DD ${centrePerformer.dd}` : 'DD —' }}</div>
            <div v-if="centrePerformer?.description" class="sb-desc">{{ diveDescription(centrePerformer) }}</div>
          </div>

          <!-- Live judges' scores for the active diver. Pills are styled
               with the same .j-score / .j-dropped classes the
               Completed-Dives panel uses, so the visual vocabulary is
               consistent. Once the panel is full, the high + low pills
               shade out via .j-dropped and the Dive Total appears
               below.
               STABLE LAYOUT: every block here renders for ANY
               centrePerformer (active OR on-deck) so the layout is
               identical between "On Deck, Diver Alpha" and "Current
               Performer, Diver Alpha (mid-dive)". The judge tiles are
               placeholder dash pills until scores arrive; the
               dive-total wrapper has a reserved min-height; the rank
               line wraps in a slot div with a min-height so its
               eventual appearance doesn't push the catch-up + Up Next
               blocks below it down. -->
          <div v-if="centrePerformer" class="sb-live-judges">
            <template v-for="slot in liveJudgeSlots" :key="slot.judge_number">
              <!-- Live chips: one per panel seat, each carrying its own
                   judge_number. Wrap in a RouterLink when we know who
                   the judge is so spectators can click through to
                   /judge-profile; fall back to a non-clickable span
                   before the panel has loaded. -->
              <RouterLink v-if="panelByNumber.get(slot.judge_number)"
                    :to="`/judge-profile/${panelByNumber.get(slot.judge_number).judge_id}`"
                    :class="['j-score', 'j-link',
                             slot.filled ? `j-${slot.category}` : 'j-empty',
                             slot.dropped ? 'j-dropped' : '']"
                    v-tip="judgeTooltip(panelByNumber.get(slot.judge_number), { dropped: slot.dropped })">
                {{ slot.filled ? slot.value.toFixed(1) : '—' }}
              </RouterLink>
              <span v-else
                    :class="['j-score',
                             slot.filled ? `j-${slot.category}` : 'j-empty',
                             slot.dropped ? 'j-dropped' : '']"
                    v-tip="slot.dropped ? $msg('Dropped by trim rule') : $msg('Judge identity not available')">
                {{ slot.filled ? slot.value.toFixed(1) : '—' }}
              </span>
            </template>
          </div>
          <div v-if="centrePerformer" class="sb-live-total-slot">
            <div v-show="liveDiveTotal != null" class="sb-live-total">
              <span class="sb-live-total-label">{{ $msg('Dive Total') }}</span>
              <span class="sb-live-total-value">{{ liveDiveTotal != null ? liveDiveTotal.toFixed(1) : '' }}</span>
            </div>
          </div>
          <div v-if="centrePerformer" class="sb-live-rank-slot">
            <div v-show="activeDiver && activeDiverRank" class="sb-live-rank">
              {{ $msg('Currently') }} <strong>{{ activeDiverRank ? ordinal(activeDiverRank) : '' }}</strong>
            </div>
          </div>
          <!-- Catch-up projection: table per podium target with the average
               judge score the active diver needs over the remaining
               dives. Caps at 10 (anything above reads "Not possible").
               Mirrors the Control Room panel so the audience and the
               operator see the same chase math. -->
          <div v-if="activeProjection" :class="['sb-projection', `sb-projection-${activeProjection.kind}`]">
            <template v-if="activeProjection.kind === 'chase'">
              <div class="sb-projection-head">
                {{ $msg('Catch-up') }}
                <template v-if="activeProjection.remaining === 0">{{ $msg('— no dives left') }}</template>
                <template v-else-if="activeProjection.remaining != null">
                  — <strong>{{ activeProjection.remaining }}</strong>
                  {{ activeProjection.remaining === 1 ? $msg('dive') : $msg('dives') }} {{ $msg('left') }}
                </template>
                {{ $msg('· currently') }} {{ ordinal(activeProjection.currentRank) }}
              </div>
              <div v-for="t in activeProjection.targets" :key="`${t.rank}-${t.name}`" class="sb-catchup-row">
                <span class="sb-catchup-rank">{{ ordinal(t.rank) }}</span>
                <span class="sb-catchup-name">{{ t.name }}</span>
                <span :class="['sb-catchup-target', t.possible === false ? 'sb-catchup-impossible' : '']">
                  <template v-if="t.possible === false">
                    {{ $msg('not possible') }}
                  </template>
                  <template v-else-if="t.avgJudge == null">
                    +{{ t.gap.toFixed(1) }} {{ $msg('pts') }}
                  </template>
                  <template v-else-if="t.avgJudge === 0">
                    {{ $msg('already there') }}
                  </template>
                  <template v-else>
                    {{ $msg('avg') }} {{ t.avgJudge.toFixed(1) }}
                  </template>
                </span>
              </div>
            </template>
            <template v-else-if="activeProjection.kind === 'lead'">
              <div class="sb-projection-head">
                {{ $msg('Leading by') }} <strong>+{{ activeProjection.gap.toFixed(1) }}</strong>
              </div>
              <div class="sb-catchup-row">
                <span class="sb-catchup-rank">2nd</span>
                <span class="sb-catchup-name">{{ activeProjection.runnerUp }}</span>
                <span :class="['sb-catchup-target', activeProjection.possible === false ? 'sb-catchup-impossible' : '']">
                  <!-- possible first: a runner-up with no dives left has no
                       average to show, and still can't overtake -->
                  <template v-if="activeProjection.possible === false">
                    {{ $msg('can\'t overtake') }}
                  </template>
                  <template v-else-if="activeProjection.avgJudge == null">
                    +{{ activeProjection.gap.toFixed(1) }} {{ $msg('pts') }}
                  </template>
                  <template v-else>
                    {{ $msg('needs avg') }} {{ activeProjection.avgJudge.toFixed(1) }}
                  </template>
                </span>
              </div>
            </template>
            <template v-else-if="activeProjection.kind === 'pre'">
              {{ $msg('No completed dives yet.') }} {{ activeProjection.leaderName }} {{ $msg('leads at') }}
              <strong>{{ activeProjection.leaderTotal.toFixed(1) }}</strong>.
            </template>
            <template v-else-if="activeProjection.kind === 'unopposed'">
              {{ activeProjection.activeName }} {{ $msg('unopposed — only diver entered.') }}
            </template>
          </div>

          <!-- Up Next: each row reads
                 R# · order-in-round · Name · TST · 103B · DD 1.6 · Forward 1½ Somersaults Pike
               so a spectator scanning the panel knows exactly
               who's up, what they're doing, and how hard it is.
               Hidden when the queue is empty (end-of-meet) so we
               don't dangle a blank panel. Filters out the current
               active diver so they're not double-shown.
               At rest only the next 3 dives render — keeps the
               centre column light. A "Show N more" toggle below
               expands to the full upcoming list. -->
          <div v-if="upcomingDisplay.length" class="up-next">
            <div class="up-next-label">
              {{ $msg('Up Next ·') }} {{ upcomingDisplay.length }} {{ $msg('remaining') }}
            </div>
            <div class="up-next-scroll">
              <!-- Same anchored-toggle pattern as the history
                   columns: render the v-for over preview-or-all,
                   inject the toggle button INSIDE the loop after
                   the last preview row so it stays at a fixed
                   position when expanded. -->
              <template v-for="(u, i) in (upNextShowAll ? upcomingDisplay : upcomingPreview)"
                        :key="`${u.competitor_id || u.full_name}-${u.round_number}-${u.round_order || i}`">
              <div class="up-next-row">
                <span class="up-next-rd">R{{ u.round_number }}</span>
                <span class="up-next-pos">{{ u.round_order }}</span>
                <span class="up-next-name">
                  <RouterLink v-if="hasResultProfile(u.competitor_id)"
                              :to="`/profile/${u.competitor_id}`"
                              class="diver-link">{{ u.full_name }}</RouterLink>
                  <template v-else>{{ u.full_name }}</template>
                  <span v-if="u.country_code" class="up-next-ctry">{{ u.country_code }}</span>
                  <template v-if="u.partner_name">
                    <span class="up-next-amp">&amp;</span>
                    <RouterLink v-if="hasResultProfile(u.partner_id)"
                                :to="`/profile/${u.partner_id}`"
                                class="diver-link">{{ u.partner_name }}</RouterLink>
                    <template v-else>{{ u.partner_name }}</template>
                  </template>
                  <span v-if="u.club_name && !u.country_code" class="up-next-club">{{ u.club_name }}</span>
                </span>
                <span v-if="u.dive_code" class="up-next-code">
                  {{ u.dive_code }}<span class="up-next-letter">{{ u.position }}</span>
                </span>
                <span v-if="u.dd" class="up-next-dd">DD {{ parseFloat(u.dd).toFixed(1) }}</span>
                <span v-if="u.description || u.position" class="up-next-desc">
                  {{ diveDescription(u) }}
                </span>
              </div>
              <button
                v-if="i === UP_NEXT_PREVIEW_COUNT - 1
                      && upcomingDisplay.length > UP_NEXT_PREVIEW_COUNT"
                class="up-next-toggle"
                @click="upNextShowAll = !upNextShowAll"
              >
                {{ upNextShowAll
                    ? $msg('Show fewer ↑')
                    : $msg('Show {0} more ↓', upcomingDisplay.length - UP_NEXT_PREVIEW_COUNT) }}
              </button>
              </template>
            </div>
          </div>
        </div>
      </div>

      <!-- Right: Standings -->
      <!-- sb-col-standings: kept, and trimmed to a top-3, by ?overlay=minimal -->
      <div class="sb-col sb-col-standings">
        <div class="col-head">
          <span>{{ $t('scoreboard.standings') }}</span>
          <div class="tabs">
            <button
              :class="['tab', standingsTab === 'final' ? 'tab-active' : '']"
              @click="standingsTab = 'final'"
            >{{ $msg('Final') }}</button>
            <button
              :class="['tab', standingsTab === 'by-round' ? 'tab-active' : '']"
              @click="standingsTab = 'by-round'"
            >{{ $msg('By Round') }}</button>
          </div>
        </div>
        <div class="col-body">
          <!-- Final view (existing), augmented with movement vs previous round -->
          <template v-if="standingsTab === 'final'">
            <p v-if="!standings.length" style="color:var(--text-3);font-size:12px;text-align:center;padding:2rem">{{ $msg('No standings yet') }}</p>
            <div v-for="(s, i) in standings" :key="i" class="standing">
              <div :class="['standing-rank', rankClass((s.rank ?? i + 1) - 1)]">{{ s.rank ?? i + 1 }}</div>
              <div class="standing-id">
                <div class="standing-name">
                  <RouterLink v-if="hasResultProfile(s.competitor_id)"
                              :to="`/profile/${s.competitor_id}`"
                              class="diver-link">{{ s.full_name }}</RouterLink>
                  <template v-else>{{ s.full_name }}</template>
                  <span v-if="s.country_code" class="standing-country">{{ s.country_code }}</span>
                </div>
                <div v-if="s.partner_name" class="standing-partner">
                  &amp;
                  <RouterLink v-if="hasResultProfile(s.partner_id)"
                              :to="`/profile/${s.partner_id}`"
                              class="diver-link">{{ s.partner_name }}</RouterLink>
                  <template v-else>{{ s.partner_name }}</template>
                  <span v-if="s.partner_country" class="standing-country">{{ s.partner_country }}</span>
                </div>
                <div v-if="s.club_name" class="standing-club">{{ s.club_name }}</div>
              </div>
              <div class="standing-score">
                <!-- "=" marker when two or more divers share this place
                     on an equal total. Per World Aquatics Art 4.1.5 they
                     share the placing (no tie-break) — the marker tells
                     spectators the identical totals are a genuine tie. -->
                <span v-if="s.is_tied_on_total" class="tie-marker"
                      v-tip="$msg('Tied on total — shares this place (World Aquatics Art 4.1.5: equal totals are a tie)')">=</span>
                {{ parseFloat(s.total).toFixed(1) }}
              </div>
            </div>
          </template>

          <!-- Round-by-round view: cumulative rank with movement arrows -->
          <template v-else>
            <p v-if="!leaderboardRounds.length" style="color:var(--text-3);font-size:12px;text-align:center;padding:2rem">{{ $msg('No rounds completed yet') }}</p>
            <div v-for="round in leaderboardRounds" :key="round.round_number" class="round-block">
              <button
                class="round-head"
                @click="expandedRound = expandedRound === round.round_number ? null : round.round_number"
              >
                <span>{{ $msg('Round') }} {{ round.round_number }}</span>
                <span class="round-caret">{{ expandedRound === round.round_number ? '▾' : '▸' }}</span>
              </button>
              <div v-if="expandedRound === round.round_number" class="round-body">
                <div v-for="r in round.rankings" :key="r.public_id || r.competitor_id" class="lb-row">
                  <div :class="['lb-rank', rankClass(r.rank - 1)]">{{ r.rank }}</div>
                  <div :class="['lb-mv', movementClass(r.movement)]">
                    {{ movementSymbol(r.movement) }}
                  </div>
                  <div class="lb-name">
                    <RouterLink v-if="hasResultProfile(r.competitor_id)"
                                :to="`/profile/${r.competitor_id}`"
                                class="diver-link">{{ r.full_name }}</RouterLink>
                    <template v-else>{{ r.full_name }}</template>
                    <span v-if="r.country_code" class="standing-country">{{ r.country_code }}</span>
                  </div>
                  <div class="lb-cum">{{ r.cumulative_total.toFixed(1) }}</div>
                </div>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- Body: Completed event recap (only when an event is selected
         and it has finished). Sits next to the live body branch
         above; the v-if chain is:
           !currentEventId  → list mode
           !isCompleted      → live broadcast
           else              → recap below -->
    <div class="sb-completed" v-else-if="isCompleted">
      <!-- Top metadata strip -->
      <div class="meta-strip">
        <div class="meta-left">
          <div class="meta-name">{{ currentEvent?.name }}</div>
          <div class="meta-tags">
            <span v-if="archiveResults?.event?.org_name" class="meta-tag meta-org">{{ archiveResults.event.org_name }}</span>
            <span v-if="currentEvent?.gender" class="meta-tag">{{ $msg(currentEvent.gender) }}</span>
            <span v-if="currentEvent?.height" class="meta-tag">{{ currentEvent.height }}</span>
            <span v-if="currentEvent?.total_rounds" class="meta-tag">{{ currentEvent.total_rounds }} {{ $msg('rounds') }}</span>
            <span v-if="currentEvent?.number_of_judges" class="meta-tag">{{ currentEvent.number_of_judges }} {{ $msg('judges') }}</span>
            <span v-if="currentEvent?.created_at" class="meta-tag meta-date">{{ fmtDate(currentEvent.created_at) }}</span>
          </div>
        </div>
        <!-- Not on /broadcast: a projector has no use for downloads (the
             stream overlay hides them too), and the floating exit X sat
             right on top of "Start list", so a click there left broadcast
             mode instead. The ordinary recap keeps them. -->
        <div v-if="!broadcastMode" class="export-actions">
          <a :href="`/api/events/${currentEventId}/results.pdf`"
             target="_blank" rel="noopener"
             class="btn btn-ghost btn-sm">PDF</a>
          <a :href="`/api/events/${currentEventId}/results.csv`"
             class="btn btn-ghost btn-sm">CSV</a>
          <a :href="`/api/events/${currentEventId}/start-list.pdf`"
             target="_blank" rel="noopener"
             class="btn btn-ghost btn-sm">{{ $msg('Start list') }}</a>
        </div>
      </div>

      <!-- End-of-event recap. One centred column so the
           leaderboard sits dead centre on the page rather than
           being flanked by sidebars. Stack order: podium spotlight
           (top 3) → tabbed leaderboard (per-diver dives or
           round-by-round) → meet highlights. -->
      <div class="completed-recap">
        <!-- Podium spotlight: top 3, slightly elevated treatment.
             Each podium-name is a /profile/<id> link when we have
             a competitor_id for that row (individual + synchro
             events). Team rows have NULL competitor_id so the
             team name renders as plain text. -->
        <div v-if="standings.length >= 3" class="podium">
          <div class="podium-step podium-2">
            <div class="podium-medal silver">2</div>
            <div class="podium-name">
              <RouterLink v-if="hasResultProfile(standings[1].competitor_id)"
                          :to="`/profile/${standings[1].competitor_id}`"
                          class="diver-link">{{ standings[1].full_name }}</RouterLink>
              <template v-else>{{ standings[1].full_name }}</template>
            </div>
            <div class="podium-country">{{ standings[1].country_code || '' }}</div>
            <div class="podium-total">{{ parseFloat(standings[1].total).toFixed(1) }}</div>
          </div>
          <div class="podium-step podium-1">
            <div class="podium-medal gold">1</div>
            <div class="podium-name">
              <RouterLink v-if="hasResultProfile(standings[0].competitor_id)"
                          :to="`/profile/${standings[0].competitor_id}`"
                          class="diver-link">{{ standings[0].full_name }}</RouterLink>
              <template v-else>{{ standings[0].full_name }}</template>
            </div>
            <div class="podium-country">{{ standings[0].country_code || '' }}</div>
            <div class="podium-total">{{ parseFloat(standings[0].total).toFixed(1) }}</div>
          </div>
          <div class="podium-step podium-3">
            <div class="podium-medal bronze">3</div>
            <div class="podium-name">
              <RouterLink v-if="hasResultProfile(standings[2].competitor_id)"
                          :to="`/profile/${standings[2].competitor_id}`"
                          class="diver-link">{{ standings[2].full_name }}</RouterLink>
              <template v-else>{{ standings[2].full_name }}</template>
            </div>
            <div class="podium-country">{{ standings[2].country_code || '' }}</div>
            <div class="podium-total">{{ parseFloat(standings[2].total).toFixed(1) }}</div>
          </div>
        </div>

        <!-- Medal table: only when 2+ distinct codes appeared on the
             standings (an international meet, or a state / club meet
             with more than one state or club in it). Gold/silver/bronze
             per code, sorted Olympic-style, headed by what the codes are. -->
        <div v-if="countryMedalTable" class="recap-card medal-card">
          <div class="col-head">
            <span>{{ medalTableHeading.title }}</span>
          </div>
          <div class="col-body">
            <div class="medal-grid">
              <div class="medal-head-row">
                <div class="medal-rank">#</div>
                <div class="medal-country">{{ medalTableHeading.column }}</div>
                <div class="medal-cell medal-gold-head">🥇</div>
                <div class="medal-cell medal-silver-head">🥈</div>
                <div class="medal-cell medal-bronze-head">🥉</div>
              </div>
              <div
                v-for="(row, i) in countryMedalTable"
                :key="row.code"
                class="medal-row"
              >
                <div class="medal-rank">{{ i + 1 }}</div>
                <div class="medal-country">{{ row.code }}</div>
                <div class="medal-cell">{{ row.gold }}</div>
                <div class="medal-cell">{{ row.silver }}</div>
                <div class="medal-cell">{{ row.bronze }}</div>
              </div>
            </div>
          </div>
        </div>

        <!-- Leaderboard card: every diver in rank order with their
             per-dive breakdown (judges' scores, dive code, position,
             DD, dive total). Final tab is the per-diver view; the
             By-Round tab keeps the older round-by-round leaderboard
             with movement arrows. -->
        <div class="recap-card">
          <div class="col-head">
            <span>{{ $msg('Final Leaderboard') }}</span>
            <div class="tabs">
              <button
                :class="['tab', standingsTab === 'final' ? 'tab-active' : '']"
                @click="standingsTab = 'final'"
              >{{ $msg('Final') }}</button>
              <button
                :class="['tab', standingsTab === 'by-round' ? 'tab-active' : '']"
                @click="standingsTab = 'by-round'"
              >{{ $msg('By Round') }}</button>
            </div>
          </div>
          <div class="col-body">
            <template v-if="standingsTab === 'final'">
              <p v-if="!divesByDiver.length" style="color:var(--text-3);font-size:12px;text-align:center;padding:2rem">{{ $msg('No dive data recorded') }}</p>
              <template v-else>
              <!-- Dive-by-dive toggle. ON by default → the recap
                   shows only the final standings (rank · diver ·
                   total). Toggling OFF expands every diver into
                   their full per-dive scoresheet (code, DD, each
                   judge's score, dive total). -->
              <div class="breakdown-toggle-bar">
                <label class="score-toggle">
                  <input type="checkbox" v-model="finalScoresOnly">
                  <span class="score-toggle-track"><span class="score-toggle-thumb"></span></span>
                  <span class="score-toggle-text">{{ $msg('Final scores only') }}</span>
                </label>
                <span class="score-toggle-hint">
                  {{ finalScoresOnly
                    ? $msg('Final standings only — switch off for each diver’s dives')
                    : $msg('Showing every dive') }}
                </span>
              </div>

              <!-- Default: condensed final standings, one row per
                   diver / pair / team in rank order. -->
              <ol v-if="finalScoresOnly" class="final-standings">
                <li v-for="block in divesByDiver" :key="block.name" class="fs-row">
                  <div class="fs-rank" :class="rankClass(block.rank - 1)">{{ block.rank }}</div>
                  <div class="fs-id">
                    <div class="fs-name">
                      <RouterLink v-if="!block.isTeam && hasResultProfile(block.dives[0]?.competitor_id)"
                                  :to="`/profile/${block.dives[0].competitor_id}`"
                                  class="diver-link">{{ block.name }}</RouterLink>
                      <template v-else>{{ block.name }}</template>
                      <span v-if="block.country" class="diver-country">{{ block.country }}</span>
                      <template v-if="block.partner">
                        <span class="diver-amp">&amp;</span>
                        <RouterLink v-if="hasResultProfile(block.partner_id)"
                                    :to="`/profile/${block.partner_id}`"
                                    class="diver-link">{{ block.partner }}</RouterLink>
                        <template v-else>{{ block.partner }}</template>
                        <span v-if="block.partner_country" class="diver-country">{{ block.partner_country }}</span>
                      </template>
                    </div>
                    <div v-if="block.club" class="fs-club">{{ block.club }}</div>
                  </div>
                  <div class="fs-total" v-if="block.total != null">{{ parseFloat(block.total).toFixed(1) }}</div>
                </li>
              </ol>

              <!-- Toggled off: full per-diver dive-by-dive breakdown. -->
              <template v-else>
              <div v-for="block in divesByDiver" :key="block.name" class="diver-block">
                <div class="diver-head">
                  <div class="diver-rank-badge" :class="rankClass(block.rank - 1)">{{ block.rank }}</div>
                  <div class="diver-id">
                    <div class="diver-id-row">
                      <div class="diver-name">
                        <!-- For team-mode blocks the name is the team, not a
                             single diver, so skip the link. For
                             individual + synchro the leader's
                             competitor_id sits on every one of their
                             dive rows. -->
                        <RouterLink v-if="!block.isTeam && hasResultProfile(block.dives[0]?.competitor_id)"
                                    :to="`/profile/${block.dives[0].competitor_id}`"
                                    class="diver-link">{{ block.name }}</RouterLink>
                        <template v-else>{{ block.name }}</template>
                        <span v-if="block.country" class="diver-country">{{ block.country }}</span>
                        <template v-if="block.partner">
                          <span class="diver-amp">&amp;</span>
                          <RouterLink v-if="hasResultProfile(block.partner_id)"
                                      :to="`/profile/${block.partner_id}`"
                                      class="diver-link">{{ block.partner }}</RouterLink>
                          <template v-else>{{ block.partner }}</template>
                          <span v-if="block.partner_country" class="diver-country">{{ block.partner_country }}</span>
                        </template>
                      </div>
                      <div class="diver-total" v-if="block.total != null">{{ parseFloat(block.total).toFixed(1) }} {{ $msg('pts') }}</div>
                    </div>
                    <div v-if="block.club" class="diver-club">{{ block.club }}</div>
                  </div>
                </div>
                <div class="dive-table">
                  <div class="dive-row dive-head-row">
                    <div class="dr-round">Rd</div>
                    <div class="dr-code">{{ $msg('Dive') }}</div>
                    <div class="dr-dd"><JargonTip term="DD" /></div>
                    <div class="dr-judges">{{ $msg('Judge Scores') }}</div>
                    <div class="dr-total">{{ $msg('Total') }}</div>
                  </div>
                  <div v-for="d in block.dives" :key="d.round_number + (d.full_name || '')" class="dive-row">
                    <div class="dr-round">R{{ d.round_number }}</div>
                    <div class="dr-code">
                      <span v-if="block.isTeam" class="dr-team-member">
                        <!-- Per-dive team-member name links to
                             that diver's profile so the recap
                             reads as a navigable scoresheet. -->
                        <RouterLink v-if="hasResultProfile(d.competitor_id)"
                                    :to="`/profile/${d.competitor_id}`"
                                    class="diver-link">{{ d.full_name }}</RouterLink>
                        <template v-else>{{ d.full_name }}</template>
                      </span>
                      <span class="dr-code-main">{{ [d.dive_code, d.position].filter(Boolean).join(' ') }}</span>
                      <RecordChip v-if="recordMarksFor(d)" :marks="recordMarksFor(d)" class="dr-record" />
                      <span v-if="d.description" class="dr-code-desc">{{ diveDescription(d) }}</span>
                    </div>
                    <div class="dr-dd">{{ d.dd != null ? parseFloat(d.dd).toFixed(1) : '—' }}</div>
                    <div class="dr-judges">
                      <template v-if="currentEvent?.event_type === 'synchro_pair'">
                        <div v-for="g in (groupedSynchroScoresForDisplay(d.judge_scores, currentEvent.number_of_judges) || [])"
                             :key="g.role"
                             :class="['judge-group', `judge-group-${g.role}`]">
                          <span class="judge-group-label">{{ g.label }}</span>
                          <template v-for="(j, si) in g.scores" :key="si">
                            <RouterLink v-if="judgeForSynchro(d, g.role, si)"
                                  :to="`/judge-profile/${judgeForSynchro(d, g.role, si).judge_id}`"
                                  :class="['j-score', 'j-link', `j-${j.category}`, j.dropped ? 'j-dropped' : '']"
                                  v-tip="judgeTooltip(judgeForSynchro(d, g.role, si), { dropped: j.dropped })">
                              {{ j.value.toFixed(1) }}
                            </RouterLink>
                            <span v-else
                                  :class="['j-score', `j-${j.category}`, j.dropped ? 'j-dropped' : '']"
                                  v-tip="j.dropped ? $msg('Dropped by trim rule') : $msg('Judge identity not available')">
                              {{ j.value.toFixed(1) }}
                            </span>
                          </template>
                        </div>
                      </template>
                      <template v-else>
                        <template v-for="(j, si) in annotatedScores(d.judge_scores, currentEvent?.number_of_judges)" :key="si">
                          <RouterLink v-if="judgeForIndex(d.judge_numbers, si)"
                                :to="`/judge-profile/${judgeForIndex(d.judge_numbers, si).judge_id}`"
                                :class="['j-score', 'j-link', `j-${j.category}`, j.dropped ? 'j-dropped' : '']"
                                v-tip="judgeTooltip(judgeForIndex(d.judge_numbers, si), {
                                          dropped: j.dropped,
                                          perDiveRank: judgePerDiveRank(judgeForIndex(d.judge_numbers, si), d.competitor_id, d.round_number),
                                          roundNumber: d.round_number,
                                        })">
                            {{ j.value.toFixed(1) }}
                          </RouterLink>
                          <span v-else
                                :class="['j-score', `j-${j.category}`, j.dropped ? 'j-dropped' : '']"
                                v-tip="j.dropped ? $msg('Dropped by trim rule') : $msg('Judge identity not available')">
                            {{ j.value.toFixed(1) }}
                          </span>
                        </template>
                      </template>
                      <!-- Officials-only audit history. Sits at the trailing
                           edge of the judges' chip row (.dr-judges
                           already flex-wraps so the extra pill flows
                           naturally). Component self-gates on
                           org-admin, spectators don't see anything. -->
                      <ScoreHistoryButton
                        v-if="currentEventId && hasResultProfile(d.competitor_id)"
                        :event-id="currentEventId"
                        :competitor-id="d.competitor_id || block.id"
                        :round-number="d.round_number"
                      />
                    </div>
                    <div class="dr-total">
                      {{ parseFloat(d.total_dive_score).toFixed(1) }}
                    </div>
                  </div>
                </div>
              </div>
              </template>
              </template>
            </template>

            <!-- Round-by-round leaderboard with movement arrows -->
            <template v-else>
              <p v-if="!leaderboardRounds.length" style="color:var(--text-3);font-size:12px;text-align:center;padding:2rem">{{ $msg('No round data available') }}</p>
              <div v-for="round in leaderboardRounds" :key="round.round_number" class="round-block">
                <button
                  class="round-head"
                  @click="expandedRound = expandedRound === round.round_number ? null : round.round_number"
                >
                  <span>{{ $msg('Round') }} {{ round.round_number }}</span>
                  <span class="round-caret">{{ expandedRound === round.round_number ? '▾' : '▸' }}</span>
                </button>
                <div v-if="expandedRound === round.round_number" class="round-body">
                  <div v-for="r in round.rankings" :key="r.public_id || r.competitor_id" class="lb-row">
                    <div :class="['lb-rank', rankClass(r.rank - 1)]">{{ r.rank }}</div>
                    <div :class="['lb-mv', movementClass(r.movement)]">
                      {{ movementSymbol(r.movement) }}
                    </div>
                    <div class="lb-id">
                      <div class="lb-name">
                        <RouterLink v-if="hasResultProfile(r.competitor_id)"
                                    :to="`/profile/${r.competitor_id}`"
                                    class="diver-link">{{ r.full_name }}</RouterLink>
                        <template v-else>{{ r.full_name }}</template>
                        <span v-if="r.country_code" class="standing-country">{{ r.country_code }}</span>
                      </div>
                      <div v-if="r.club_name" class="lb-club">{{ r.club_name }}</div>
                    </div>
                    <div class="lb-cum">{{ r.cumulative_total.toFixed(1) }}</div>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </div>

        <!-- Judge Ranking Analysis. Section is collapsed by default, the
             data is already in memory (eager-fetched alongside the
             recap payload so the chip tooltips can use it on first
             hover), so opening the section is a zero-network-call
             expansion. The table component takes the payload via
             prop, no internal fetch. Available on every Completed
             event type: individual / synchro_pair / team. -->
        <div v-if="isCompleted" class="recap-card jra-section">
          <button
            class="col-head jra-toggle"
            type="button"
            @click="judgeRankingExpanded = !judgeRankingExpanded">
            <span>{{ $msg('Judge Ranking Analysis') }}</span>
            <span class="jra-caret">{{ judgeRankingExpanded ? '▾' : '▸' }}</span>
          </button>
          <div v-if="judgeRankingExpanded" class="col-body">
            <JudgeRankingTable
              :event-id="currentEventId"
              :payload="judgeRankingPayload"
              @loaded="onJudgeRankingLoaded" />
          </div>
        </div>

        <!-- Meet highlights: sits below the leaderboard so it doesn't
             compete for attention with the per-diver results. -->
        <div v-if="eventStats" class="stats-panel">
          <div class="stats-head">{{ $msg('Meet Highlights') }}</div>
          <div v-if="eventStats.margin != null" class="stat-row">
            <span class="stat-label">{{ $msg('Margin of victory') }}</span>
            <span class="stat-value">{{ eventStats.margin.toFixed(2) }}</span>
          </div>
          <div v-if="eventStats.highest" class="stat-row">
            <span class="stat-label">{{ $msg('Highest dive total') }}</span>
            <span class="stat-value">{{ eventStats.highest.total.toFixed(1) }}</span>
          </div>
          <div v-if="eventStats.highest" class="stat-sub">
            {{ eventStats.highest.diver }} · R{{ eventStats.highest.round }} · {{ eventStats.highest.code }}
          </div>
          <div v-if="eventStats.biggestDD" class="stat-row">
            <span class="stat-label">{{ $msg('Biggest DD attempted') }}</span>
            <span class="stat-value">{{ eventStats.biggestDD.dd.toFixed(1) }}</span>
          </div>
          <div v-if="eventStats.biggestDD" class="stat-sub">
            {{ eventStats.biggestDD.diver }} · R{{ eventStats.biggestDD.round }} · {{ eventStats.biggestDD.code }}
          </div>
          <div class="stat-row">
            <span class="stat-label">{{ $msg('Perfect 10s awarded') }}</span>
            <span class="stat-value">{{ eventStats.perfectTens }}</span>
          </div>
          <div v-if="eventStats.avgJudgeScore != null" class="stat-row">
            <span class="stat-label">{{ $msg('Avg judge score') }}</span>
            <span class="stat-value">{{ eventStats.avgJudgeScore.toFixed(2) }}</span>
          </div>
          <div class="stat-row">
            <span class="stat-label">{{ $msg('Competitors / dives') }}</span>
            <span class="stat-value">{{ eventStats.competitors }} / {{ eventStats.totalDives }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Score overlay removed, the inline pills + dive total +
         "currently Nth" line under the active diver carry the
         spotlight now. The fullscreen flash was disorienting because
         it hid the rest of the scoreboard for 4s on every dive. -->

  </div>
</template>

<style scoped src="./ScoreboardView.css"></style>
