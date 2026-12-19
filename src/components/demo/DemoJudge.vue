<script setup>
// The visitor replaces the third seat. Keep other marks hidden until submission.
import { computed, nextTick, ref } from 'vue'
const props = defineProps({ game: { type: Object, required: true } })
const heading = ref(null)
const dive = computed(() => props.game.pool.currentActive)
const panel = computed(() => dive.value.scores ? props.game.history[0].panel : null)
const whole = ref(null)
const half = ref(false)
const mark = computed(() => whole.value === null ? null : whole.value + (half.value ? 0.5 : 0))

function pick(n) {
  whole.value = n
  if (n === 10) half.value = false
}

function toggleHalf() {
  if (whole.value === 10) return
  whole.value ??= 0
  half.value = !half.value
}

function submit() {
  props.game.judge(mark.value)
  nextTick(() => heading.value.focus({ preventScroll: true }))
}

function advance() {
  props.game.advance()
  whole.value = null
  half.value = false
  nextTick(() => heading.value.focus())
}
</script>

<template>
  <div class="judge">
    <div ref="heading" class="current" tabindex="-1">
      <span>{{ $t('records.col_dive') }} {{ game.pool.currentIndex + 1 }} / {{ game.pool.roster.length }}</span>
      <h3>{{ dive.full_name }}</h3>
      <span dir="ltr">{{ game.event.height }} · {{ dive.dive_code }}{{ dive.position }} · {{ $t('dive_directory.col_dd') }} {{ dive.dd }}</span>
    </div>
    <p class="cue">{{ $t('home.demo.' + dive.cue) }}</p>

    <template v-if="!panel">
      <div class="keypad">
        <button v-for="n in 9" :key="n" class="btn btn-ghost" :aria-pressed="whole === n" @click="pick(n)">{{ n }}</button>
        <button class="btn btn-ghost" :aria-pressed="half" :disabled="whole === 10"
                @click="toggleHalf">½</button>
        <button v-for="n in [0, 10]" :key="n" class="btn btn-ghost" :aria-pressed="whole === n" @click="pick(n)">{{ n }}</button>
      </div>
      <div class="action">
        <output>{{ $t('home.demo.yours') }} <b>{{ mark?.toFixed(1) ?? '—' }}</b></output>
        <button class="btn btn-primary" :disabled="mark === null" @click="submit">{{ $t('judge.submit_score') }}</button>
      </div>
    </template>
    <template v-else>
      <div class="marks" aria-live="polite">
        <div v-for="(_, i) in panel.slots" :key="i" :class="{ yours: i === 2 }">
          <span>{{ i === 2 ? $t('home.demo.yours') : 'J' + (i + 1) }}</span>
          <s v-if="panel.slots[i].dropped">{{ panel.slots[i].value.toFixed(1) }}</s>
          <strong v-else>{{ panel.slots[i].value.toFixed(1) }}</strong>
        </div>
      </div>
      <div class="math" dir="ltr">
        ({{ panel.slots.filter(s => !s.dropped).map(s => s.value).join(' + ') }}) × {{ dive.dd }} =
        <b>{{ panel.total.toFixed(2) }}</b>
      </div>
      <p class="help">{{ $t('guide.glossary.trim') }}</p>
      <div v-if="!game.last" class="action">
        <button class="btn btn-primary" @click="advance">{{ $t('control.next_diver') }}</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.judge { min-width: 0; padding: 1rem; }
.current, .action { display: flex; align-items: center; gap: .75rem; }
h3, p { margin: 0; }
p { color: var(--fg-2); font-size: 14px; }
.btn { min-height: 44px; white-space: normal; }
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
@media (max-width: 440px) {
  .marks { gap: 3px; }
  .marks strong, .marks s { font-size: 14px; }
}
</style>
