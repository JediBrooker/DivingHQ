<script setup>
// Between turns only. The arena owns live inputs and replays. No part of
// the fictional field is sent to the meet or scoring APIs.
import { computed, ref, nextTick, onUnmounted } from 'vue'
import {
  ArrowRight,
  ChartNoAxesColumn,
  Check,
  ChevronRight,
  FastForward,
  Flag,
  ListOrdered,
  Medal,
  Pencil,
  Play,
  Trophy,
  X,
} from '@lucide/vue'
import { uiText } from '@/lib/copy.js'
import { diveDescription } from '@/composables/useDiveLabel.js'
import { events, validateList } from '../lists.js'
import { lookupDive } from '../catalogue.js'
import {
  changeList,
  changeWindow,
  createCompetition,
  currentTurn,
  cuts,
  following,
  gap,
  nextStage,
  skipRival,
  stages,
  status,
  table,
} from '../competition.js'
import ListBuilder from './ListBuilder.vue'
import DiveOrder from './DiveOrder.vue'
import HighScores from './HighScores.vue'
import { finalEntry } from '../highScores.js'

const props = defineProps({ initial: String, saved: Object, noSave: Boolean })
const meet = defineModel()
const emit = defineEmits(['close', 'turn', 'save'])
const setup = ref(!meet.value)
const event = ref(meet.value?.event ?? props.initial)
const format = ref('final')
const ordered = ref(!meet.value?.scores.length)
const editing = ref('')
const editor = ref()
const selection = ref({})
const board = ref(false)
const entry = computed(() => meet.value && finalEntry(meet.value))
const selected = computed(() => events[event.value])
const schedule = computed(() => (format.value === 'full' ? stages : ['final']))
const rounds = computed(() => selected.value.preset.length)
const finalList = computed({
  get: () => selection.value[event.value + 'final'] ?? Array(rounds.value).fill(''),
  set: (list) => {
    selection.value[event.value + 'final'] = list
  },
})
const confirmed = (s) => {
  const codes = selection.value[event.value + s]
  return codes && validateList(event.value, codes).valid
}
const ready = computed(() => schedule.value.every(confirmed))
function useList() {
  for (const s of schedule.value) {
    if (format.value === 'final' || !confirmed(s))
      selection.value[event.value + s] = [...props.saved[event.value]]
  }
}
function posted(tag) {
  meet.value.posted = tag
  emit('save')
}
const busy = ref(false)
const now = ref(Date.now())
const timer = setInterval(() => (now.value = Date.now()), 1000)
let disposed = false
onUnmounted(() => {
  disposed = true
  clearInterval(timer)
})
const titles = computed(() => ({
  preliminary: uiText('Preliminary'),
  semi: uiText('Semi-Final'),
  final: uiText('Final'),
}))
const proposed = (s) => (confirmed(s) ? selection.value[event.value + s] : props.saved[event.value])
const turn = computed(() => currentTurn(meet.value))
const outcome = computed(() => status(meet.value))
const sorted = computed(() => table(meet.value))
const player = computed(() => sorted.value.find((r) => r.id === 0))
const rows = computed(() =>
  ordered.value ? [...sorted.value].sort((a, b) => a.start - b.start) : sorted.value,
)
const next = computed(() => following(meet.value))
const rankText = computed(() => (meet.value.scores.length ? '#' + player.value.rank : '—'))
const nextDive = computed(() => lookupDive(selected.value.height, turn.value.code))
const margin = computed(() => gap(meet.value))
const locked = computed(() => !setup.value && now.value > meet.value.closedAt + changeWindow)
const remaining = computed(() =>
  Math.max(0, Math.ceil((meet.value.closedAt + changeWindow - now.value) / 1000)),
)
const points = (n) => (n / 100).toFixed(2)
const signed = (n) => (n > 0 ? '+' : '') + points(n)
const name = (id) => (id === 0 ? uiText('You') : meet.value.field[id].name)
const medals = computed(() => [null, uiText('Gold'), uiText('Silver'), uiText('Bronze')])
const end = computed(() => ['finished', 'eliminated'].includes(outcome.value))
const expanded = ref(null)
function resumeEvent() {
  event.value = meet.value.event
  setup.value = false
}
function start() {
  if (!ready.value) return
  const lists = Object.fromEntries(schedule.value.map((s) => [s, proposed(s)]))
  meet.value = createCompetition(event.value, format.value, lists)
  setup.value = false
  ordered.value = true
  expanded.value = null
  emit('save')
}
async function edit(s) {
  editing.value = s
  await nextTick()
  editor.value.edit(setup.value ? proposed(s) : meet.value.field[0].lists[s])
}
function submit(h, codes) {
  if (setup.value) selection.value[event.value + editing.value] = [...codes]
  else {
    now.value = Date.now()
    if (locked.value) return
    changeList(meet.value, codes, now.value)
    emit('save')
  }
  editing.value = ''
}
function advance() {
  nextStage(meet.value)
  expanded.value = null
  ordered.value = true
  emit('save')
}
async function skip() {
  if (busy.value) return
  busy.value = true
  ordered.value = false
  // Yield to paint between batches on slower phones. A checkpoint after
  // each rival means closing the tab never loses a completed turn.
  try {
    while (!disposed && turn.value?.id) {
      const since = performance.now()
      do {
        skipRival(meet.value)
        emit('save')
      } while (turn.value?.id && performance.now() - since < 24)
      if (turn.value?.id) await new Promise((resolve) => setTimeout(resolve, 0))
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <HighScores
    v-if="board"
    :initial="event"
    :entry="entry"
    :final-event="meet?.event"
    :posted="meet?.posted"
    @posted="posted"
    @back="board = false"
    @close="emit('close')"
  />
  <div v-else-if="editing">
    <div class="edit-title">
      {{ titles[editing] }} · {{ selected.height }} m
      <span v-if="locked" role="alert"> · {{ $msg('dive list locked') }} · WA 6.7.3</span>
    </div>
    <ListBuilder ref="editor" :locked="locked" :fixed-event="event" @cancel="editing = ''" @save="submit" />
  </div>
  <section v-else class="cup" data-testid="cup">
    <header>
      <div>
        <small v-if="!setup"
          >{{ $t(event[0] === 'w' ? 'records.women' : 'records.men') }} · {{ selected.height }} m ·
          {{ meet.order.length }} {{ $msg('divers') }}</small
        >
        <h2><Trophy :size="22" />{{ setup ? $msg('Competition') : titles[meet.stage] }}</h2>
      </div>
      <button
        class="btn btn-ghost scores-link"
        :disabled="busy"
        data-testid="high-scores"
        @click="board = true"
      >
        <ChartNoAxesColumn :size="17" />{{ $t('game.highScores') }}
      </button>
      <button
        class="btn btn-ghost close"
        :aria-label="$t('common.close')"
        :disabled="busy"
        @click="emit('close')"
      >
        <X :size="20" />
      </button>
    </header>
    <template v-if="setup">
      <div class="events">
        <button
          v-for="(option, id) in events"
          :key="id"
          :data-testid="'event-' + id"
          class="btn btn-ghost"
          :aria-pressed="id === event"
          @click="event = id"
        >
          {{ $t(id[0] === 'w' ? 'records.women' : 'records.men') }} · {{ option.height }} m
        </button>
      </div>
      <div class="formats">
        <button
          v-for="id in ['final', 'full']"
          :key="id"
          :data-testid="id"
          :aria-pressed="format === id"
          @click="format = id"
        >
          <component :is="id === 'full' ? Flag : Medal" :size="22" />
          <b>{{ $t(id === 'full' ? 'game.fullEvent' : 'game.quickFinal') }}</b>
          <span v-if="id === 'full'" dir="ltr">24 → 18 → 12</span>
          <span v-else>12 {{ $msg('divers') }}</span>
        </button>
      </div>
      <p>{{ $t('game.contestRules') }}</p>
      <div class="order-title">
        <b>{{ $msg('Dive lists') }} · {{ $t('coach.dive_lists.rounds_count', { n: rounds }) }}</b>
        <button class="btn btn-ghost" data-testid="use-list" @click="useList">
          {{ $t('game.useList') }}
        </button>
      </div>
      <DiveOrder v-if="format === 'final'" v-model="finalList" :event="event" compact />
      <div v-else class="lists">
        <button
          v-for="s in schedule"
          :key="s"
          :data-testid="'edit-' + s"
          @click="edit(s)"
          :aria-label="$msg('Edit dive list') + ' · ' + titles[s]"
        >
          <Check v-if="confirmed(s)" :size="16" />
          <span
            ><b>{{ titles[s] }}</b
            ><span class="codes" dir="ltr">{{ proposed(s).join(' · ') }}</span></span
          >
          <strong>DD {{ validateList(event, proposed(s)).dd.toFixed(1) }}</strong
          ><Pencil :size="16" />
        </button>
      </div>
      <footer>
        <button v-if="meet" class="btn btn-ghost" @click="resumeEvent">
          {{ $msg('Cancel') }}
        </button>
        <button class="btn btn-primary" data-testid="start-event" :disabled="!ready" @click="start">
          {{ $msg('Start the draw') }}<ArrowRight :size="18" />
        </button>
      </footer>
    </template>
    <template v-else>
      <div class="summary" :class="{ medal: outcome === 'finished' && player.rank <= 3 }">
        <div>
          <small>{{ $msg('You') }}</small>
          <strong data-testid="place">{{ rankText }} · {{ points(player.total) }}</strong>
        </div>
        <div v-if="end || outcome === 'qualified'" role="status" data-testid="outcome">
          <Medal v-if="outcome === 'finished' && player.rank <= 3" :size="22" />
          <b>{{
            outcome === 'finished'
              ? medals[player.rank] || $msg('Final standings')
              : $t(outcome === 'qualified' ? 'game.qualified' : 'game.eliminated')
          }}</b>
        </div>
        <template v-else>
          <div>
            <small>{{
              meet.stage === 'final' ? $t('game.podium') : $msg('cut') + ' · ' + cuts[meet.stage]
            }}</small
            ><strong dir="ltr">{{ signed(margin) }}</strong>
          </div>
          <div v-if="meet.stage === 'final'">
            <small>{{ $msg('Gold') }}</small
            ><strong dir="ltr" data-testid="gold-gap">{{ signed(gap(meet, 1)) }}</strong>
          </div>
          <div>
            <small>{{ $msg('Round') }}</small
            ><strong>{{ turn.round }} / {{ selected.preset.length }}</strong>
          </div>
        </template>
      </div>
      <button
        v-if="entry && !meet.posted"
        class="btn btn-primary"
        data-testid="post-final"
        @click="board = true"
      >
        <Trophy :size="17" />{{ $t('game.postScore') }} · {{ points(entry.total) }}
      </button>
      <div class="next" v-if="turn">
        <div>
          <b>{{ name(turn.id) }} · {{ turn.code }} · DD {{ nextDive.dd.toFixed(1) }}</b
          ><small>{{ diveDescription(nextDive) }}</small>
        </div>
        <button
          v-if="turn.id"
          class="btn btn-ghost"
          data-testid="watch-rival"
          :disabled="busy"
          @click="emit('turn')"
        >
          <Play :size="16" />{{ $msg('Watch') }}
        </button>
      </div>
      <div v-if="outcome === 'qualified'" class="next">
        <div>
          <b>{{ titles[next] }} · {{ $msg('Dive lists') }}</b>
          <small dir="ltr">{{ meet.field[0].lists[next].join(' · ') }}</small>
        </div>
        <button class="btn btn-ghost" :disabled="locked" @click="edit(next)">
          <Pencil :size="16" />{{ $msg('Edit') }} {{ Math.floor(remaining / 60) }}:{{
            String(remaining % 60).padStart(2, '0')
          }}
        </button>
      </div>
      <div v-if="meet.history.length && end" class="history">
        <span v-for="prior in meet.history" :key="prior.stage"
          >{{ titles[prior.stage] }} · {{ points(table(meet, prior).find((r) => r.id === 0).total) }}</span
        >
      </div>
      <div v-if="!end" class="tabs">
        <button class="btn btn-ghost" :aria-pressed="!ordered" @click="ordered = false">
          {{ $msg('Standings') }}
        </button>
        <button class="btn btn-ghost" :aria-pressed="ordered" @click="ordered = true">
          <ListOrdered :size="16" />{{ $msg('Start order') }}
        </button>
      </div>
      <div v-if="!end" class="board" :key="meet.stage + ordered" tabindex="0">
        <div class="line labels">
          <span>#</span><span>{{ $msg('Diver') }}</span
          ><span>{{ $msg('Dive') }}</span
          ><span>{{ $msg('Score') }}</span
          ><span>{{ $msg('Total') }}</span>
        </div>
        <template v-for="(r, i) in rows" :key="r.id">
          <button
            class="line"
            :class="{
              me: !r.id,
              up: turn?.id === r.id,
              cut: !ordered && r.rank <= cuts[meet.stage] && rows[i + 1]?.rank > cuts[meet.stage],
            }"
            data-testid="standing"
            :aria-expanded="expanded === r.id"
            @click="expanded = expanded === r.id ? null : r.id"
          >
            <span>{{ ordered ? r.start : meet.scores.length ? r.rank : '–' }}</span>
            <b><ChevronRight v-if="turn?.id === r.id" :size="14" />{{ name(r.id) }}</b>
            <span>{{ meet.field[r.id].lists[meet.stage][(turn?.round ?? selected.preset.length) - 1] }}</span>
            <span>{{
              r.dives.length === (turn?.round ?? selected.preset.length) ? points(r.dives.at(-1)) : '—'
            }}</span>
            <b>{{ points(r.total) }}</b>
          </button>
          <div v-if="expanded === r.id" class="breakdown">
            <span v-for="(code, i) in meet.field[r.id].lists[meet.stage]" :key="code"
              >{{ code }}<b>{{ i < r.dives.length ? points(r.dives[i]) : '—' }}</b></span
            >
          </div>
        </template>
      </div>
      <small v-if="noSave" role="alert">{{ $t('game.noSave') }}</small>
      <footer>
        <button class="btn btn-ghost" :disabled="busy" @click="setup = true">
          {{ $t('game.newEvent') }}
        </button>
        <button v-if="end" class="btn btn-primary" @click="emit('close')">{{ $msg('Close') }}</button>
        <button v-else-if="!turn" class="btn btn-primary" data-testid="advance" @click="advance">
          {{ titles[next] }}<ArrowRight :size="18" />
        </button>
        <button v-else-if="turn.id" class="btn btn-primary" data-testid="skip" :disabled="busy" @click="skip">
          <FastForward :size="17" />{{ busy ? '…' : $t('game.skipAhead') }}
        </button>
        <button v-else class="btn btn-primary" data-testid="my-turn" @click="emit('turn')">
          <Play :size="16" />{{ meet.restart ? $t('game.restart') : $msg('Dive') }} {{ turn.code }}
        </button>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.cup {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 22px 22px 0;
  scroll-padding-bottom: 64px;
  color: var(--fg);
  font-size: 14px;
  max-height: 92dvh;
  overflow: auto;
  box-sizing: border-box;
}
.cup > * {
  flex-shrink: 0;
}
header,
.order-title,
footer,
h2,
.tabs,
.next,
.lists button,
.summary,
.summary div[role] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
h2 {
  margin: 0;
  font-size: 23px;
  overflow-wrap: anywhere;
  justify-content: flex-start;
  letter-spacing: -0.03em;
}
h2 svg,
.lists svg,
.up svg {
  color: var(--accent);
  flex-shrink: 0;
}
button {
  font: inherit;
  color: inherit;
  cursor: pointer;
  touch-action: manipulation;
}
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
button:disabled {
  cursor: default;
  opacity: 0.55;
}
.scores-link {
  margin-inline-start: auto;
  color: var(--accent);
}
header > div {
  min-width: 0;
}
header small,
.scores-link {
  overflow-wrap: anywhere;
}
.order-title {
  gap: 6px;
}
.order-title b {
  font-size: 15px;
}
.close {
  flex: none;
  padding: 7px;
}
.events,
.formats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
}
.cup .btn-primary {
  color: var(--fg-on-accent);
}
.summary small::first-letter {
  text-transform: uppercase;
}
.cup .btn {
  font-weight: 650;
  gap: 6px;
  line-height: 1.25;
  white-space: normal;
  font-size: 14px;
  min-height: 38px;
}
.events button {
  padding: 7px;
}
.events button[aria-pressed='true'],
.tabs button[aria-pressed='true'] {
  color: var(--fg-on-accent);
  background: var(--accent);
  border-color: var(--accent);
}
.formats {
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.formats button {
  display: grid;
  gap: 5px;
  text-align: start;
  padding: 14px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}
.formats b {
  font-size: 17px;
}
.formats button[aria-pressed='true'] {
  color: var(--accent);
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--surface));
}
small,
p,
.codes,
.formats span,
.labels {
  display: block;
  color: var(--fg-3);
  font-size: 13px;
  line-height: 1.35;
  margin: 0;
}
.codes {
  margin-top: 4px;
}
.edit-title {
  padding: 16px 18px 0;
  font-weight: 650;
}
.lists button {
  width: 100%;
  text-align: start;
  padding: 12px 0;
  border: 0;
  border-top: 1px solid var(--border);
  background: none;
}
.lists strong {
  margin-inline-start: auto;
  white-space: nowrap;
  font-size: 13px;
}
.summary {
  padding: 14px 16px;
  border-radius: var(--radius-lg);
  background: var(--pool-ink);
  color: var(--pool-light);
  flex-wrap: wrap;
}
.summary small {
  color: var(--pool-light);
  font-size: 12px;
}
.summary strong {
  font-size: 18px;
  font-variant-numeric: tabular-nums;
}
.summary div:first-child strong,
.summary div[role] {
  color: var(--pool-action);
}
.summary.medal div[role] {
  color: #ffdc84;
  font-size: 18px;
}
.next {
  min-height: 40px;
}
.next small {
  margin-top: 3px;
}
.history {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--fg-3);
}
.tabs {
  justify-content: flex-start;
  gap: 6px;
}
.tabs .btn {
  min-height: 32px;
  font-size: 13px;
  padding: 6px 12px;
}
.cup > .board {
  flex: 1 1 auto;
  overflow: auto;
  min-height: 130px;
  max-height: 43dvh;
  scrollbar-width: thin;
}
.line {
  width: 100%;
  background: var(--surface);
  border: 0;
  border-bottom: 1px solid var(--border);
  display: grid;
  grid-template-columns: 34px minmax(76px, 1fr) repeat(3, 16%);
  align-items: center;
  text-align: end;
  padding: 9px 8px;
  font-size: 14px;
  box-sizing: border-box;
}
.line > :nth-child(-n + 2) {
  text-align: start;
  display: flex;
  align-items: center;
  overflow-wrap: anywhere;
}
.labels {
  position: sticky;
  top: 0;
  overflow-wrap: anywhere;
  column-gap: 2px;
  font-weight: 600;
  font-size: 12px;
  background: var(--surface-2);
}
.me,
.line:hover,
.breakdown {
  background: color-mix(in srgb, var(--accent) 8%, var(--surface));
}
.me {
  color: var(--accent);
}
.cut {
  border-bottom: 2px solid var(--accent);
}
.breakdown {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 3px;
  text-align: center;
  font-size: 12px;
  padding: 8px 1px;
}
.breakdown b {
  display: block;
}
footer {
  position: sticky;
  bottom: 0;
  z-index: 2;
  padding-block: 8px 14px;
  background: var(--surface);
  border-top: 1px solid var(--border);
}
footer button {
  min-height: 44px;
}
footer .btn-primary {
  flex: 1;
}
@media (max-width: 560px) {
  .scores-link svg,
  header h2 svg {
    display: none;
  }
  header {
    gap: 5px;
  }
  .scores-link {
    max-width: 36%;
  }
  .order-title button {
    max-width: 49%;
    overflow-wrap: anywhere;
  }
  .order-title b,
  .formats,
  .events {
    overflow-wrap: anywhere;
  }
  .order-title b {
    font-size: 14px;
  }
  .formats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  h2 {
    font-size: 18px;
    gap: 6px;
  }
  .cup {
    padding: 14px 14px 0;
    gap: 10px;
  }
  .events {
    grid-template-columns: 1fr 1fr;
  }
  .formats button {
    padding: 10px;
  }
  .formats b {
    font-size: 15px;
  }
  .summary {
    padding: 10px;
    gap: 6px;
  }
  .summary strong {
    font-size: 14px;
  }
  .line {
    font-size: 12px;
    grid-template-columns: 22px minmax(64px, 1fr) 16% 17% 19%;
    padding: 10px 4px;
  }
  .cup .btn {
    font-size: 13px;
    padding: 7px 9px;
  }
  .summary small,
  .labels {
    font-size: 11px;
  }
}
</style>
