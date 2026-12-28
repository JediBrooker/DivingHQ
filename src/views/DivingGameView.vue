<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Volume2, VolumeX } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { uiText } from '@/lib/copy.js'
import { diveDescription } from '@/composables/useDiveLabel.js'
import { events, validateList } from '@/game/lists.js'
import { catalogue, lookupDive } from '@/game/catalogue.js'
import {
  createCompetition,
  currentTurn,
  skipRival,
  table,
  restoreCompetition,
  saveCompetition,
} from '@/game/competition.js'
import { finalEntry } from '@/game/highScores.js'
import GameArena from '@/game/ui/GameArena.vue'
import HighScores from '@/game/ui/HighScores.vue'
import DivePreview from '@/game/ui/DivePreview.vue'
import spring from '@/game/art/3m.svg'
import tower from '@/game/art/10m.svg'

const { t } = useI18n()
// A quick final must never replace a full competition saved from practice.
const slot = 'divinghq.game.arcade'
const meet = ref(restoreCompetition(undefined, slot))
const page = ref('home')
const surface = ref()
const id = ref(meet.value?.event ?? 'w3')
const lists = ref(
  Object.fromEntries(
    Object.entries(events).map(([key, event]) => [key, Array(event.preset.length).fill('')]),
  ),
)
if (meet.value) lists.value[id.value] = [...meet.value.field[0].lists.final]
const codes = computed(() => lists.value[id.value])
const valid = computed(() => validateList(id.value, codes.value))
const height = computed(() => events[id.value].height)
const options = computed(() => catalogue.filter((d) => d.height === height.value))
const dives = computed(() => codes.value.map((code) => lookupDive(height.value, code)))
const sex = (key) => t(key[0] === 'w' ? 'records.women' : 'records.men')
const apparatus = (key) => (events[key].height === 3 ? uiText('3m Springboard') : uiText('10m Platform'))
const label = (key) => sex(key) + ' · ' + apparatus(key)
const preview = ref(0)
const replay = ref(0)
const runNumber = ref(0)
const sound = ref(true)
const choice = ref(0)
const high = ref(null)
const noSave = ref(false)
const boardFrom = ref('home')
const entry = computed(() => meet.value && finalEntry(meet.value))
const rows = computed(() => (meet.value ? table(meet.value) : []))
const player = computed(() => rows.value.find((row) => row.id === 0))
const points = (n) => (n / 100).toFixed(2)
const inArena = computed(() => ['play', 'practice'].includes(page.value))
let audio
function beep() {
  if (!sound.value || !window.AudioContext) return
  audio ??= new AudioContext()
  if (audio.state === 'suspended') audio.resume().catch(() => {})
  const osc = audio.createOscillator(),
    gain = audio.createGain(),
    at = audio.currentTime
  osc.type = 'square'
  osc.frequency.value = 620
  osc.frequency.exponentialRampToValueAtTime(930, at + 0.075)
  gain.gain.value = 0.033
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.105)
  osc.connect(gain).connect(audio.destination)
  osc.start()
  osc.stop(at + 0.11)
}
watch(
  [page, id],
  async ([screen, key], _, cleanup) => {
    if (screen !== 'home') return
    high.value = null
    const controller = new AbortController()
    cleanup(() => controller.abort())
    try {
      const res = await fetch('/api/game/high-scores/' + key, {
        credentials: 'omit',
        signal: controller.signal,
      })
      if (!res.ok) return
      const data = await res.json()
      if (!controller.signal.aborted) high.value = data.scores[0]?.total ?? null
    } catch {
      /* The title remains playable offline. */
    }
  },
  { immediate: true },
)
function go(screen, eventId = id.value) {
  id.value = eventId
  if (screen === 'scores') boardFrom.value = page.value
  if (screen === 'watch') preview.value = 0
  if (screen === 'home') choice.value = 0
  page.value = screen
  nextTick(() => {
    if (!surface.value) return
    surface.value.scrollTop = 0
    if (screen === 'events') surface.value.querySelector('.event.selected')?.focus({ preventScroll: true })
    else surface.value.focus({ preventScroll: true })
  })
}
function back() {
  go(
    { events: 'home', list: 'events', watch: 'list', scores: boardFrom.value, results: 'home' }[page.value] ??
      'home',
  )
}
function save() {
  noSave.value = !saveCompetition(meet.value, undefined, slot)
}
function posted(result) {
  meet.value.posted = result
  save()
}
// Finish the current round before showing the player's place. Simulate the
// next round's earlier starters only when the player advances.
function scored() {
  const m = meet.value
  while (currentTurn(m)?.id && m.scores.length % m.order.length) skipRival(m)
  save()
}
function next() {
  const m = meet.value
  id.value = m.event
  while (currentTurn(m)?.id) skipRival(m)
  save()
  if (m.closedAt != null) return go('results')
  runNumber.value++
  go('play')
}
function start() {
  if (!valid.value.valid) return
  meet.value = createCompetition(id.value, 'final', { final: codes.value })
  next()
}
function keyboard(e) {
  if (inArena.value || e.altKey || e.metaKey || e.ctrlKey || e.target.closest('select,input,textarea')) return
  if (e.key === 'Escape' && page.value !== 'home') {
    e.preventDefault()
    back()
    return
  }
  if (e.key.startsWith('Arrow') && ['events', 'home'].includes(page.value)) {
    const home = page.value === 'home'
    const buttons = [...surface.value.querySelectorAll(home ? '.menu button' : '.event')]
    const step =
      !home && matchMedia('(min-width:631px)').matches && ['ArrowUp', 'ArrowDown'].includes(e.key) ? 2 : 1
    const i = home ? choice.value : buttons.indexOf(document.activeElement)
    const delta = ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -step : step
    e.preventDefault()
    buttons[(i + delta + buttons.length) % buttons.length].focus()
  }
  if (!e.target.closest('button,a') && ['Enter', ' '].includes(e.key)) {
    e.preventDefault()
    if (!e.repeat) surface.value.querySelector('.chosen, .gold:enabled')?.click()
  }
}
onMounted(() => window.addEventListener('keydown', keyboard))
onUnmounted(() => {
  window.removeEventListener('keydown', keyboard)
  audio?.close()
})
</script>

<template>
  <GameArena
    v-if="inArena"
    :key="runNumber"
    :arcade="page === 'play' ? meet : null"
    @scored="scored"
    @next="next"
    @menu="go('home')"
  />
  <main v-else id="cabinet" :class="page" @click.capture="$event.target.closest('button') && beep()">
    <div id="surface" tabindex="-1" ref="surface">
      <template v-if="page === 'home'">
        <div class="hud" dir="ltr">
          <span><b>1UP</b>{{ meet?.event === id ? points(player.total) : '000.00' }}</span>
          <span
            ><b>{{ $t('game.hi') }}</b
            >{{ high === null ? '—' : points(high) }}</span
          >
          <button class="icon" :aria-pressed="sound" :aria-label="$t('game.sound')" @click="sound = !sound">
            <Volume2 v-if="sound" /><VolumeX v-else />
          </button>
        </div>
        <div class="hero" dir="ltr">
          <div class="brand">
            <img src="../game/art/title.svg" alt="DivingHQ" />
            <div class="sub">{{ $t('game.series') }}</div>
            <i class="star"></i><i class="star"></i>
          </div>
          <div class="menu">
            <button
              data-testid="begin"
              class="action"
              :class="{ chosen: choice === 0 }"
              @focus="choice = 0"
              @pointerenter="choice = 0"
              @click="go('events')"
            >
              {{ $t('game.begin') }}
            </button>
            <button
              data-testid="leaderboard"
              class="action"
              :class="{ chosen: choice === 1 }"
              @focus="choice = 1"
              @pointerenter="choice = 1"
              @click="go('scores')"
            >
              <img src="../game/art/trophy.svg" alt="" />{{ $t('game.board') }}
            </button>
          </div>
        </div>
        <div class="foot">
          <button v-if="meet" class="saved" data-testid="arcade-resume" @click="next">
            {{ meet.closedAt === null ? $msg('Resume') : $msg('Final standings') }}
          </button>
          <span v-else><i class="coin"></i>{{ $t('game.free') }}</span>
          <RouterLink to="/">© <span>DivingHQ</span></RouterLink>
        </div>
      </template>
      <section v-else-if="page === 'scores'" class="panel board">
        <HighScores
          :initial="id"
          :final-event="meet?.event"
          :entry="entry"
          :posted="meet?.posted"
          @posted="posted"
          @back="back"
          @close="go('home')"
          @select="id = $event"
        />
        <button class="gold action" @click="go('events')">{{ $t('game.begin') }}</button>
      </section>
      <section v-else class="panel" :class="page">
        <header>
          <button class="back" @click="back">‹ {{ $msg('Back') }}</button
          ><span class="arc-label">{{
            page === 'results'
              ? $msg('Final standings')
              : page === 'watch'
                ? $msg('Preview')
                : page === 'events'
                  ? '01 / 02'
                  : '02 / 02'
          }}</span>
        </header>
        <template v-if="page === 'events'">
          <h1>{{ $t('game.chooseEvent') }}</h1>
          <div class="grid">
            <button
              v-for="(event, key) in events"
              :key="key"
              class="event"
              :class="{ selected: key === id }"
              :data-testid="'choose-' + key"
              @click="go('list', key)"
            >
              <img :src="event.height === 3 ? spring : tower" alt="" />
              <span
                ><small class="arc-label">{{ sex(key) }}</small
                ><strong>{{ apparatus(key) }}</strong
                ><small>{{ event.preset.length }} {{ $msg('Dives') }}</small></span
              >
            </button>
          </div>
          <button class="practice" data-testid="practice" @click="go('practice')">
            {{ $t('game.title') }}
          </button>
        </template>
        <template v-else-if="page === 'list'">
          <h1>{{ $t('game.chooseDives') }}</h1>
          <div class="row info">
            <b>{{ label(id) }}</b
            ><button data-testid="quick-pick" class="chip" @click="lists[id] = [...events[id].preset]">
              {{ $t('game.quick') }}
            </button>
          </div>
          <div
            v-for="(d, i) in dives"
            :key="i"
            class="row dive"
            :class="{ error: valid.duplicates.includes(i) }"
          >
            <span class="px">{{ String(i + 1).padStart(2, '0') }}</span>
            <label>
              <select v-model="codes[i]" :aria-label="$msg('Dive') + ' ' + (i + 1)">
                <option value="">{{ $t('game.chooseDive') }}</option>
                <option v-for="opt in options" :key="opt.code" :value="opt.code">
                  {{ opt.code }} — {{ diveDescription(opt) }} (DD {{ opt.dd.toFixed(1) }})
                </option>
              </select>
              <template v-if="d"
                ><b class="px">{{ d.code }}</b
                ><span>{{ diveDescription(d) }}</span></template
              ><span v-else>{{ $t('game.chooseDive') }}</span>
            </label>
            <small v-if="d">DD {{ d.dd.toFixed(1) }}</small
            ><span>▾</span>
          </div>
          <div class="row summary">
            <span role="status">
              <span v-if="valid.duplicates.length" class="bad">{{ $t('game.duplicate') }}</span>
              <span v-else-if="valid.groupShortfall > valid.unavailable.length" class="bad">{{
                $t('game.groups')
              }}</span>
              <span v-else-if="valid.valid" class="ok">✓ {{ $t('game.ready') }}</span>
              <span v-else>{{ codes.length - valid.unavailable.length }} / {{ codes.length }}</span> </span
            ><b>{{ $msg('Total') }} DD {{ valid.dd.toFixed(1) }}</b>
          </div>
          <div class="controls launch">
            <button class="action" data-testid="preview-list" :disabled="!valid.valid" @click="go('watch')">
              {{ $t('game.preview') }}
            </button>
            <button data-testid="start-game" class="action gold" :disabled="!valid.valid" @click="start">
              {{ $t('game.start') }}
            </button>
          </div>
        </template>
        <template v-else-if="page === 'watch'">
          <h1>{{ $t('game.preview') }}</h1>
          <div class="row info">
            <b>{{ label(id) }}</b
            ><span>{{ $msg('Round {0}/{1}', preview + 1, codes.length) }}</span>
          </div>
          <DivePreview :key="preview + '-' + replay" :dive="dives[preview]" />
          <div class="row caption">
            <b class="px">{{ codes[preview] }}</b
            ><span>{{ diveDescription(dives[preview]) }}</span
            ><strong>DD {{ dives[preview].dd.toFixed(1) }}</strong>
          </div>
          <div class="controls watchButtons">
            <button class="action" @click="replay++">{{ $t('game.replay') }}</button>
            <button
              v-if="preview + 1 < codes.length"
              class="action"
              data-testid="preview-next"
              @click="preview++"
            >
              {{ $t('meet_day.next_dive') }}
            </button>
            <button v-else class="action" @click="back">{{ $msg('Edit') }}</button>
            <button class="action gold" data-testid="start-game" @click="start">
              {{ $t('game.start') }}
            </button>
          </div>
        </template>
        <template v-else-if="page === 'results'">
          <h1>{{ label(meet.event) }}</h1>
          <div class="row info">
            <b>{{ $msg('You') }} · #{{ player.rank }}</b
            ><b class="px">{{ points(player.total) }}</b>
          </div>
          <div class="standing">
            <div v-for="row in rows" :key="row.id" :class="{ player: !row.id }">
              <span>{{ row.rank }}</span
              ><span>{{ row.id ? meet.field[row.id].name : $msg('You') }}</span
              ><b>{{ points(row.total) }}</b>
            </div>
          </div>
          <p v-if="noSave" role="alert">{{ $t('game.noSave') }}</p>
          <div class="controls launch">
            <button class="action" @click="go('events')">{{ $t('game.newEvent') }}</button>
            <button
              class="action gold"
              data-testid="arcade-post"
              @click="go('scores', meet.event)"
            >
              {{ entry && !meet.posted ? $t('game.postScore') : $t('game.board') }}
            </button>
          </div>
        </template>
      </section>
    </div>
  </main>
</template>

<style scoped src="../game/ui/arcade.css"></style>
