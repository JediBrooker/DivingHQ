<script setup>
// A visitor plays one panel seat or operates the same fictional round.
// Only the calculation is shared with live events. All state dies on unmount.
import { computed, nextTick, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { RotateCcw, Trophy, Waves } from '@lucide/vue'
import { livePanel } from '@/composables/useScoreTrim'
import { sharedRanks } from '@/lib/standings'

// 3 m springboard, World Aquatics Part Four Appendix 9. In Judge mode
// the visitor replaces the third mark before any others are revealed.
const dives = [
  { name: 'Mia Park', code: '105B', dd: 2.4, cue: 'clean', marks: [6.5, 7, 7.5, 8, 8.5] },
  { name: 'Zoe Silva', code: '105C', dd: 2.2, cue: 'vertical', marks: [8, 8.5, 8.5, 8, 9] },
  { name: 'Ava Chen', code: '107C', dd: 2.8, cue: 'splash', marks: [6, 6.5, 7, 7, 7.5] },
]
const demo = ref(null)
const heading = ref(null)
const operator = ref(false)
const index = ref(0)
const dive = computed(() => dives[index.value])
const whole = ref(null)
const half = ref(false)
const mark = computed(() => whole.value === null ? null : whole.value + (half.value ? 0.5 : 0))
const collected = ref(false)
const results = ref([])
const published = computed(() => results.value.length > index.value)
const finished = computed(() => results.value.length === dives.length)

const panel = computed(() => {
  if (!collected.value) return null
  const scores = dive.value.marks.map((value, i) => ({
    judge_number: i + 1,
    value: !operator.value && i === 2 ? mark.value : value,
  }))
  return livePanel(scores, scores.length, 'individual', dive.value.dd)
})
const standings = computed(() => {
  const sorted = [...results.value].sort((a, b) => b.total - a.total)
  const ranks = sharedRanks(sorted)
  return sorted.map((row, i) => ({ ...row, rank: ranks[i] }))
})

function pick(n) {
  whole.value = n
  if (n === 10) half.value = false
}

function toggleHalf() {
  if (whole.value === 10) return
  whole.value ??= 0
  half.value = !half.value
}

function publish() {
  if (published.value || (operator.value ? !collected.value : mark.value === null)) return
  collected.value = true
  results.value.push({ name: dive.value.name, total: panel.value.total })
  nextTick(() => heading.value.focus({ preventScroll: true }))
}

function advance() {
  if (finished.value) {
    results.value = []
    index.value = 0
  } else {
    index.value++
  }
  collected.value = false
  whole.value = null
  half.value = false
  nextTick(() => heading.value.focus())
}

// Vue Router mounts the homepage after the browser's initial fragment jump.
onMounted(() => {
  if (window.location.hash === '#demo-meet') demo.value.scrollIntoView()
})
</script>

<template>
  <section id="demo-meet" ref="demo" tabindex="-1" aria-labelledby="demo-title">
    <div class="intro">
      <Waves :size="28" aria-hidden="true" />
      <div>
        <h2 id="demo-title">{{ $t('home.demo.try') }}</h2>
        <p>{{ $t('home.demo.intro') }}</p>
      </div>
    </div>
    <div class="layout">
      <div class="desk">
        <div class="roles">
          <button class="btn" :aria-pressed="!operator" :disabled="collected" @click="operator = false">
            {{ $t('role.judge') }}
          </button>
          <button class="btn" :aria-pressed="operator" :disabled="collected" @click="operator = true">
            {{ $t('control.page_label') }}
          </button>
        </div>
        <div ref="heading" class="current" tabindex="-1">
          <span>{{ $t('records.col_dive') }} {{ index + 1 }} / {{ dives.length }}</span>
          <h3>{{ dive.name }}</h3>
          <span dir="ltr">3 m · {{ dive.code }} · {{ $t('dive_directory.col_dd') }} {{ dive.dd }}</span>
        </div>
        <p class="cue">{{ $t('home.demo.' + dive.cue) }}</p>

        <template v-if="!collected && !operator">
          <div class="keypad">
            <button v-for="n in 9" :key="n" class="btn btn-ghost" :aria-pressed="whole === n" @click="pick(n)">{{ n }}</button>
            <button class="btn btn-ghost" :aria-pressed="half" :disabled="whole === 10"
                    @click="toggleHalf">½</button>
            <button v-for="n in [0, 10]" :key="n" class="btn btn-ghost" :aria-pressed="whole === n" @click="pick(n)">{{ n }}</button>
          </div>
          <div class="action">
            <output>{{ $t('home.demo.yours') }} <b>{{ mark?.toFixed(1) ?? '—' }}</b></output>
            <button class="btn btn-primary" :disabled="mark === null" @click="publish">{{ $t('judge.submit_score') }}</button>
          </div>
        </template>
        <template v-else>
          <div class="marks" aria-live="polite">
            <div v-for="(_, i) in dive.marks" :key="i" :class="{ yours: !operator && i === 2 }">
              <span>{{ !operator && i === 2 ? $t('home.demo.yours') : 'J' + (i + 1) }}</span>
              <strong v-if="!collected">—</strong>
              <s v-else-if="panel.slots[i].dropped">{{ panel.slots[i].value.toFixed(1) }}</s>
              <strong v-else>{{ panel.slots[i].value.toFixed(1) }}</strong>
            </div>
          </div>
          <template v-if="collected">
            <div class="math" dir="ltr">
              ({{ panel.slots.filter(s => !s.dropped).map(s => s.value).join(' + ') }}) × {{ dive.dd }} =
              <b>{{ panel.total.toFixed(2) }}</b>
            </div>
            <p class="help">{{ $t('guide.glossary.trim') }}</p>
          </template>
          <div class="action">
            <button v-if="!collected" class="btn btn-primary" @click="collected = true">{{ $t('home.demo.collect') }}</button>
            <button v-else-if="!published" class="btn btn-primary" @click="publish">{{ $t('home.demo.publish') }}</button>
            <button v-else-if="!finished" class="btn btn-primary" @click="advance">{{ $t('control.next_diver') }}</button>
            <button v-else class="btn btn-ghost" @click="advance">
              <RotateCcw :size="16" aria-hidden="true" /> {{ $t('home.demo.replay') }}
            </button>
          </div>
        </template>
      </div>
      <div class="board" aria-live="polite" aria-atomic="true">
        <h3 id="demo-standings">
          <Trophy :size="18" aria-hidden="true" />
          {{ finished ? $t('home.demo.final') : $t('scoreboard.standings') }}
        </h3>
        <table aria-labelledby="demo-standings">
          <thead><tr><th>#</th><th>{{ $t('role.diver') }}</th><th>{{ $t('records.col_score') }}</th></tr></thead>
          <tbody>
            <tr v-for="row in standings" :key="row.name" :class="{ leader: row.rank === 1 }">
              <td>{{ row.rank }}</td><th scope="row">{{ row.name }}</th><td>{{ row.total.toFixed(2) }}</td>
            </tr>
            <tr v-for="row in dives.slice(results.length)" :key="row.name" class="waiting">
              <td>–</td><th scope="row">{{ row.name }}</th><td>–</td>
            </tr>
          </tbody>
        </table>
        <RouterLink v-if="finished" class="btn btn-primary" to="/register">{{ $t('home.hero.btn_start_club') }}</RouterLink>
      </div>
    </div>
  </section>
</template>

<style scoped>
#demo-meet {
  max-width: 850px; margin: 2.25rem auto 0; text-align: start; scroll-margin-top: 5rem;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-xl);
  box-shadow: var(--shadow-lg); overflow: clip; color: var(--fg); overflow-wrap: anywhere;
}
.intro, .roles, .current, .action, .board h3 { display: flex; gap: .75rem; align-items: center; }
.intro { background: var(--accent-soft); color: var(--accent); padding: 1rem 1.5rem; }
.intro svg { flex: none; }
h2, h3, p { margin: 0; }
h2, .current h3 { font-size: 19px; font-weight: 700; }
p { color: var(--fg-2); font-size: 14px; line-height: 1.45; }
.layout { display: grid; grid-template-columns: 1.2fr 1fr; }
.desk, .board { min-width: 0; padding: 1.5rem; }
.btn { min-height: 44px; white-space: normal; }
.btn:disabled { cursor: default; opacity: .55; }
.btn:focus-visible, #demo-meet:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.roles { padding: 4px; gap: 4px; background: var(--bg); border-radius: var(--radius-lg); }
.roles .btn { flex: 1; padding: 5px; background: transparent; color: var(--fg-2); }
.roles [aria-pressed="true"] { background: var(--surface); color: var(--accent); box-shadow: var(--shadow-sm); opacity: 1; }
.current { margin-top: 1rem; flex-wrap: wrap; gap: .35rem .75rem; scroll-margin-top: 5rem; }
.current span, .help, .marks span { font-size: 12px; color: var(--fg-3); }
.current span:first-child { width: 100%; color: var(--accent); font-weight: 600; }
.cue { margin: .35rem 0 1rem; }
.keypad, .marks { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.keypad .btn { font: 600 18px var(--font-mono); padding: .25rem; }
.keypad [aria-pressed="true"] { background: var(--accent); color: var(--fg-on-accent); }
.action { flex-wrap: wrap; margin-top: 1rem; }
.action .btn { flex: 1; }
output { font-size: 13px; display: inline-flex; align-items: center; gap: .5rem; }
output b, .math b { color: var(--accent); font: 600 18px var(--font-mono); }
.marks { grid-template-columns: repeat(5, minmax(0,1fr)); }
.marks > div { display: grid; text-align: center; gap: 5px; padding: 8px 2px; background: var(--surface-2); border-radius: var(--radius); }
.marks .yours { background: var(--accent-soft); color: var(--accent); }
.marks strong, .marks s { font: 600 16px var(--font-mono); align-self: end; }
.marks s { color: var(--fg-3); text-decoration-thickness: 2px; }
.math { margin: 1rem 0 .5rem; font: 14px var(--font-mono); }
.board { background: var(--surface-2); border-inline-start: 1px solid var(--border); }
.board h3 { font-size: 16px; margin-bottom: 1rem; }
table { width: 100%; border-collapse: collapse; text-align: start; font-size: 14px; }
th, td { text-align: start; padding: .8rem .4rem; border-bottom: 1px solid var(--border); }
thead th { font-size: 12px; color: var(--fg-3); }
td { font-family: var(--font-mono); }
tr > :last-child { text-align: end; }
.waiting { color: var(--fg-3); }
.leader { color: var(--accent); background: var(--accent-soft); }
.board .btn { margin-top: 1rem; width: 100%; }
@media (max-width: 740px) {
  .layout { grid-template-columns: 1fr; }
  .desk, .board, .intro { padding: 1rem; }
  .board { border-inline-start: none; border-top: 1px solid var(--border); }
  .marks { gap: 3px; }
  .marks strong, .marks s { font-size: 14px; }
}
</style>
