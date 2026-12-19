<script setup>
// One guest session owns both events, the selected role and its local dialogs.
import { computed, defineAsyncComponent, onMounted, provide, reactive, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { History, RotateCcw, Trophy, Waves } from '@lucide/vue'
import { createDemoEvent } from '@/composables/useDemoMeet'
import { WORKFLOW_STEPS } from '@/composables/useControlStage'
import { MEET_HOLD_STORE } from '@/composables/useMeetHold'
import { useBodyScrollLock } from '@/composables/useBodyScrollLock'
import BaseModal from './BaseModal.vue'
import ModalHeader from './control/ModalHeader.vue'
import DemoJudge from './demo/DemoJudge.vue'
import DemoPool from './demo/DemoPool.vue'

const ScoreCorrectionModal = defineAsyncComponent(() => import('./control/ScoreCorrectionModal.vue'))
const demo = ref(null)
const operator = ref(true)
const games = ref([])
const run = ref(0)
const selected = ref(null)
const holds = reactive({})
provide(MEET_HOLD_STORE, holds)
const dialog = ref(null)
const editing = ref(null)
useBodyScrollLock().lockWhile(computed(() => !!dialog.value || !!editing.value))

function replay() {
  run.value++
  for (const key of Object.keys(holds)) delete holds[key]
  games.value = [createDemoEvent(3), createDemoEvent(1)]
  selected.value = games.value[0]
}
replay()

const live = computed(() => games.value.filter(g => g.event.status === 'Live'))
const setup = computed(() => selected.value.event.status === 'Upcoming')
const finished = computed(() => selected.value.event.status === 'Completed')
const current = computed(() => selected.value.pool.currentActive)
const busy = computed(() => games.value.some(g => g.collecting || holds[g.event.id]))
const judgeDisabled = computed(() => setup.value || finished.value || busy.value ||
  !!selected.value.pool.refereeCall || selected.value.pool.judgeTiles.some(t => t.scored || t.signaled))
const labels = { Upcoming: 'home.how.step01_title', Live: 'dashboard.actions.live', Completed: 'home.demo.final' }
const titles = { skip: 'home.demo.skip', finish: 'control.finalise', publish: 'home.hero.btn_scoreboard' }
// Keep live cards mounted when reviewing a finished event so each pool
// retains its own clock and auto-advance settings.
const panels = computed(() => {
  if (!operator.value) return [selected.value]
  return finished.value ? [...live.value, selected.value] : live.value
})

function openDialog(game, type) {
  selected.value = game
  dialog.value = type
}
function confirm() {
  selected.value.advance()
  dialog.value = null
}
function correct(seat, value, reason) {
  const { game, card } = editing.value
  game.amend(card.row, seat, value, reason)
}

// Vue Router mounts the homepage after the browser's initial fragment jump.
onMounted(() => {
  if (window.location.hash === '#demo-meet') demo.value.scrollIntoView()
})
</script>

<template>
  <section id="demo-meet" ref="demo" tabindex="-1" aria-labelledby="demo-title">
    <header class="intro">
      <Waves :size="28" aria-hidden="true" />
      <div>
        <h2 id="demo-title">{{ $t('home.demo.try') }}</h2>
        <p>{{ $t('home.demo.intro') }}</p>
      </div>
      <div class="roles">
        <button class="btn" :aria-pressed="operator" :disabled="!operator && !!current?.scores" @click="operator = true">
          {{ $t('control.page_label') }}
        </button>
        <button class="btn" :aria-pressed="!operator" :disabled="operator && judgeDisabled" @click="operator = false">
          {{ $t('role.judge') }}
        </button>
      </div>
    </header>

    <div class="toolbar">
      <template v-if="operator">
        <button v-for="game in games" :key="game.event.id" class="btn btn-ghost" :aria-pressed="selected === game" @click="selected = game">
          {{ game.event.height }} · {{ $t(labels[game.event.status]) }}
        </button>
      </template>
      <button class="btn btn-ghost replay" @click="replay">
        <RotateCcw :size="15" aria-hidden="true" /> {{ $t('home.demo.replay') }}
      </button>
    </div>

    <div v-if="setup" class="setup">
      <div>
        <h3>{{ selected.event.name }} · {{ selected.event.height }}</h3>
        <p>{{ $t('dashboard.judge_panel.rounds_judges', { rounds: selected.event.total_rounds, judges: selected.event.number_of_judges }) }}</p>
        <ol>
          <li v-for="row in selected.pool.roster.filter(d => d.round_number === 1)" :key="row.full_name">
            <label v-if="selected.step === 'check-in'">
              <input v-model="selected.present" type="checkbox" :value="row.full_name">
              {{ row.full_name }} · {{ row.country_code }}
            </label>
            <template v-else>{{ row.full_name }} · {{ row.country_code }}</template>
            <span v-for="d in selected.pool.roster.filter(r => r.full_name === row.full_name)" :key="d.round_number">
              · {{ d.dive_code }}{{ d.position }}
            </span>
            <b v-if="selected.event.check_in_done_at"> ✓</b>
          </li>
        </ol>
        <p>{{ $t('role.referee') }} · Sam Lee {{ selected.event.dive_order_signed_off_at ? '✓' : '' }}</p>
      </div>
      <div class="steps">
        <button v-for="(step, i) in WORKFLOW_STEPS" :key="step" class="btn"
                :class="selected.step === step ? 'btn-primary' : 'btn-ghost'"
                :disabled="selected.step !== step || !selected.present.length" @click="selected.setup()">
          <span aria-hidden="true">{{ i < WORKFLOW_STEPS.indexOf(selected.step) ? '✓' : i + 1 }}</span>
          {{ $t('home.demo.' + step) }}
        </button>
      </div>
    </div>

    <div :key="run" v-show="!setup" class="layout" :class="{ multi: operator && live.length > 1 }">
      <div v-for="game in panels" :key="game.event.id" v-show="!finished || selected === game"
           class="event-grid" :class="{ single: operator && live.length === 1 && !finished }">
        <DemoJudge v-if="!operator" :game="game" />
        <DemoPool v-else-if="game.event.status === 'Live'" :game="game" :focused="selected === game"
                  :held="!!holds[game.event.id]" :paused="!!dialog || !!editing || setup || finished"
                  @focus="selected = game" @dialog="type => openDialog(game, type)" />

        <aside v-if="operator" class="demo-history" :aria-labelledby="`history-${game.event.id}`">
          <h3 :id="`history-${game.event.id}`">
            <History :size="17" aria-hidden="true" />{{ $t('home.demo.history') }} · {{ game.event.height }}
          </h3>
          <p v-if="!finished" class="help">{{ $t('home.demo.hint') }}</p>
          <button v-for="card in game.history" :key="card.name + card.round" class="result"
                  :disabled="!game.controlled || finished || !!card.call" @click="editing = { game, card }">
            <strong>{{ card.name }} <b>{{ card.panel.total.toFixed(2) }}</b></strong>
            <span>{{ $t('audit.col_round') }} {{ card.round }} · {{ card.dive_code }}{{ card.position }} · DD {{ card.dd }}</span>
            <span class="scores" dir="ltr">
              <span v-for="(slot, i) in card.panel.slots" :key="i" :class="{ dropped: slot.dropped }">{{ slot.value.toFixed(1) }}</span>
            </span>
            <span v-for="(edit, i) in card.row.edits" :key="i">J{{ edit.seat }} · {{ edit.from }} → {{ edit.value }} {{ edit.reason }}</span>
          </button>
        </aside>

        <aside class="board">
          <h3 :id="`standings-${game.event.id}`">
            <Trophy :size="18" aria-hidden="true" />
            {{ finished ? $t('home.demo.final') : $t('scoreboard.standings') }} · {{ game.event.height }}
          </h3>
          <table :aria-labelledby="`standings-${game.event.id}`" aria-live="polite">
            <thead><tr><th>#</th><th>{{ $t('role.diver') }}</th><th>{{ $t('records.col_score') }}</th></tr></thead>
            <tbody>
              <tr v-for="row in game.standings" :key="row.name" :class="{ leader: row.rank === 1, waiting: !row.rank }">
                <td>{{ row.rank ?? '–' }}</td><th scope="row">{{ row.name }}</th><td>{{ row.total?.toFixed(2) ?? '–' }}</td>
              </tr>
            </tbody>
          </table>
          <template v-if="operator && !finished && !game.last">
            <h3>{{ $t('inbox.cat.coach_diver_up_next') }}</h3>
            <p v-for="row in game.pool.roster.slice(game.pool.currentIndex + 1)" :key="row.full_name + row.round_number" class="queue">
              {{ row.full_name }} <span>R{{ row.round_number }} · {{ row.dive_code }}{{ row.position }}</span>
            </p>
          </template>
          <template v-if="finished">
            <button v-if="operator" class="btn btn-ghost" @click="game.event.status = 'Live'">{{ $t('home.demo.undo') }}</button>
            <RouterLink class="btn btn-primary" to="/register">{{ $t('home.hero.btn_start_club') }}</RouterLink>
          </template>
        </aside>
      </div>
    </div>

    <ScoreCorrectionModal v-if="editing" :card="editing.card" :event="editing.game.event" :save-score="correct"
                          :reason-label="$t('audit.col_reason')" @close="editing = null" />
    <BaseModal v-if="dialog" max-width="480px" @close="dialog = null">
      <template #default="{ titleId }">
        <ModalHeader :title-id="titleId" :title="$t(titles[dialog])" @close="dialog = null">
          {{ selected.event.name }} · {{ selected.event.height }}
        </ModalHeader>
        <div class="lb-body">
          <h3>{{ current.full_name }} · {{ current.dive_code }}{{ current.position }}</h3>
          <template v-if="dialog === 'publish'">
            <p class="equation" dir="ltr">
              ({{ selected.history[0].panel.slots.filter(s => !s.dropped).map(s => s.value).join(' + ') }})
              × {{ current.dd }} = {{ selected.history[0].panel.total.toFixed(2) }}
            </p>
            <p>{{ $t('guide.glossary.trim') }}</p>
          </template>
          <template v-if="dialog !== 'skip'">
            <h3>{{ $t('scoreboard.standings') }}</h3>
            <p v-for="row in selected.standings" :key="row.name" class="queue">
              {{ row.rank ?? '–' }} · {{ row.name }} <b>{{ row.total?.toFixed(2) ?? '–' }}</b>
            </p>
          </template>
          <div v-if="dialog !== 'publish'" class="actions">
            <button class="btn btn-ghost" @click="dialog = null">{{ $t('common.cancel') }}</button>
            <button class="btn btn-primary" @click="confirm">{{ $t('actions.confirm') }}</button>
          </div>
        </div>
      </template>
    </BaseModal>
  </section>
</template>

<style scoped>
#demo-meet {
  margin: 2.25rem auto 0; text-align: start; scroll-margin-top: 5rem;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-xl);
  box-shadow: var(--shadow-lg); overflow: clip; color: var(--fg); overflow-wrap: anywhere;
}
.intro, .roles, .toolbar, .actions, h3, .queue, .result strong, .scores { display: flex; gap: .65rem; align-items: center; }
.intro, .toolbar, .actions { flex-wrap: wrap; }
.intro { background: var(--accent-soft); color: var(--accent); padding: 1rem 1.25rem; }
.intro svg, h3 svg { flex: none; }
.intro > div:first-of-type { flex: 1 1 260px; }
h2, h3, p { margin: 0; }
h2 { font-size: 19px; font-weight: 700; }
h3 { font-size: 16px; margin-bottom: .75rem; }
p, li { color: var(--fg-2); font-size: 14px; line-height: 1.5; }
.btn { min-height: 42px; white-space: normal; }
.btn:disabled { cursor: default; opacity: .55; }
.btn:focus-visible, #demo-meet:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.roles { padding: 4px; gap: 4px; background: var(--bg); border-radius: var(--radius-lg); }
.roles .btn { flex: 1 1 auto; padding: .5rem .9rem; background: transparent; color: var(--fg-2); }
.roles [aria-pressed="true"] { background: var(--surface); color: var(--accent); box-shadow: var(--shadow-sm); }
.toolbar { padding: .75rem 1rem; gap: .4rem; border-bottom: 1px solid var(--border); }
.toolbar [aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); border-color: var(--accent); }
.replay { margin-inline-start: auto; }
.layout, .setup, .event-grid { display: grid; gap: 1rem; min-width: 0; }
.layout, .setup { padding: 1rem; }
.multi, .setup, .event-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.multi .demo-pool { grid-column: 1 / -1; }
.multi .demo-history, .multi .board { padding: .75rem; }
.multi .scores { gap: .25rem; }
.setup { max-width: 800px; margin: auto; padding: 2rem; }
li label { display: inline-block; padding-block: .45rem; cursor: pointer; }
.steps { display: grid; gap: .4rem; }
.steps button { justify-content: flex-start; }
.demo-history, .board { min-width: 0; padding: 1rem; background: var(--surface-2); border-radius: var(--radius-lg); }
.help { font-size: 13px; }
.result { display: grid; width: 100%; text-align: start; font-size: 12px; gap: .3rem; background: var(--surface); color: var(--fg-2);
  border: 1px solid var(--border); border-radius: var(--radius); padding: .65rem; margin-top: .65rem; }
.result:enabled { cursor: pointer; }
.result:enabled:hover { border-color: var(--accent); }
.result strong, .scores, .queue { justify-content: space-between; flex-wrap: wrap; }
.result strong { font-size: 14px; color: var(--fg); }
.result b, .equation { color: var(--accent); }
.scores, .queue span, .equation, td { font-family: var(--font-mono); }
.dropped { text-decoration: line-through; color: var(--fg-3); }
.equation { margin-block: 1rem; font-size: 17px; }
.actions { margin-top: 1.5rem; justify-content: flex-end; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { text-align: start; padding: .7rem .35rem; border-bottom: 1px solid var(--border); }
thead th, .queue span { font-size: 12px; color: var(--fg-3); }
tr > :last-child { text-align: end; }
.waiting { color: var(--fg-3); }
.leader { color: var(--accent); background: var(--accent-soft); }
.board .btn { margin-top: 1rem; width: 100%; }
table + h3, p + h3 { margin-top: 1.5rem; }
.queue { padding-bottom: .45rem; }
@media (min-width: 1024px) {
  /* Align both rows even when one card grows to show a hold or judge signal. */
  .multi .event-grid { grid-row: span 2; grid-template-rows: subgrid; }
}
@media (max-width: 1023px) {
  .multi .event-grid { grid-template-columns: minmax(0, 1fr); align-content: start; }
}
@media (min-width: 980px) {
  .single { grid-template-columns: 1fr 1.55fr 1fr; }
  .single .demo-history { grid-column: 1; grid-row: 1; }
}
@media (max-width: 979px) {
  .single .demo-pool { grid-column: 1 / -1; }
}
@media (max-width: 740px) {
  .layout, .setup, .event-grid { grid-template-columns: minmax(0, 1fr); gap: .75rem; }
  .layout, .setup { padding: .65rem; }
  .multi .event-grid + .event-grid { border-top: 1px solid var(--border); padding-top: .75rem; }
  .intro, .toolbar, .board, .demo-history { padding: .8rem; }
  .intro > svg { display: none; }
  .roles { width: 100%; }
  .toolbar .btn { min-height: 38px; font-size: 12px; padding: .4rem; }
  .board { order: 1; }
  .demo-history { order: 2; }
}
</style>
