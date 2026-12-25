<script setup>
// The referee can stop an attempt before there are marks. For finished
// dives show the adjusted panel in seat order and its supporting frames.
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Trophy, CirclePlay, Gavel, Lightbulb } from '@lucide/vue'
import { uiText } from '@/lib/copy.js'

const props = defineProps({
  result: Object,
  dive: Object,
  tip: String,
  best: Number,
  demo: Boolean,
  competition: Boolean,
})
const emit = defineEmits(['inspect'])
const { t } = useI18n()
const caption = computed(() => (props.competition ? uiText('Dive points') : t('game.estimate')))
const kept = computed(() => props.result.slots.filter((j) => !j.dropped))
const judge = ref(kept.value[1])
const evidence = computed(() => {
  const r = props.result
  if (r.failed || r.restart) return r.findings
  const reasons = judge.value.deductions
  return [
    ...r.findings,
    ...(reasons.length ? reasons : [{ reason: 'entry', article: '10.6.1', tick: r.trace.contactTick }]),
  ]
})
function label(f) {
  if (f.detail) return t('game.' + f.detail)
  if (f.reason === 'position') return uiText('Position')
  if (f.reason === 'balance') return t('game.unsteady')
  return t('game.' + f.reason)
}
function measurement(f) {
  const r = props.result
  const trace = r.trace
  if (f.reason === 'number') return r.turns.toFixed(2) + ' / ' + props.dive.halfSomersaults / 2 + ' ↻'
  if (f.reason === 'position' && f.cap) return props.dive.position + ' → ' + trace.position
  if (f.reason === 'twist') return Math.round(r.twistError) + '°'
  if (f.detail === 'footOffset') return Math.round(trace.footOffset * 100) + ' cm'
  if (f.detail === 'line') return Math.round((trace.entryBend * 2.76 * 180) / Math.PI) + '°'
  if (f.reason === 'unsafe') return r.unsafe + ' / ' + r.slots.length
  return ''
}
</script>

<template>
  <div class="placement">
    <section class="scorecard" data-testid="result" :aria-label="caption">
      <header>
        <div role="status">
          <span>{{ result.restart ? $msg('Referee') : result.failed ? $msg('Failed dive') : caption }}</span>
          <strong :class="{ failure: result.failed }">{{
            result.restart ? $t('game.restart') : result.points.toFixed(2)
          }}</strong>
        </div>
        <div class="stats">
          <span v-if="!demo && !result.restart"
            ><Trophy :size="15" /> {{ $msg('Best') }} {{ best.toFixed(2) }}</span
          >
          <span v-if="dive.halfTwists && result.trace"
            >{{ $t('game.twist') }}
            <bdi dir="ltr">{{ result.twists.toFixed(2) }} / {{ dive.halfTwists / 2 }}</bdi></span
          >
          <span v-if="result.trace && !result.trace.differentNumber"
            >{{ $t('game.entry') }}
            <bdi dir="ltr"
              >{{ Math.round(result.error) > 0 ? '+' : '' }}{{ Math.round(result.error) }}°</bdi
            ></span
          >
          <span v-if="result.restart">−2.0 / {{ $msg('Judge') }} · WA 8.6.3</span>
        </div>
      </header>
      <template v-if="judge && !result.failed">
        <h3>{{ $t('game.panel') }} <small>WA 9.1.5</small></h3>
        <div class="awards" dir="ltr" role="group" :aria-label="$msg('Judge scores')">
          <button
            v-for="slot of result.slots"
            :key="slot.judge_number"
            data-testid="award"
            :class="{ dropped: slot.dropped }"
            :aria-pressed="judge.judge_number === slot.judge_number"
            :aria-label="
              $msg('Judge {0}', slot.judge_number) +
              ' · ' +
              slot.value.toFixed(1) +
              (slot.dropped ? ' · ' + $msg('Dropped by trim') : '')
            "
            @click="judge = slot"
          >
            <small>J{{ slot.judge_number }}</small>
            <s v-if="slot.dropped">{{ slot.value.toFixed(1) }}</s
            ><b v-else>{{ slot.value.toFixed(1) }}</b>
          </button>
        </div>
        <div class="math" dir="ltr">
          <span>{{ kept.map((j) => j.value.toFixed(1)).join(' + ') }} = {{ result.kept.toFixed(1) }}</span>
          <b>{{ result.kept.toFixed(1) }} × DD {{ dive.dd.toFixed(1) }} = {{ result.points.toFixed(2) }}</b>
        </div>
        <h3 aria-live="polite">
          {{ $msg('Judge {0}', judge.judge_number) }}
          <small v-if="judge.dropped">{{ $msg('Dropped by trim') }}</small>
          <bdi dir="ltr"
            >{{ judge.award.toFixed(1)
            }}<template v-if="judge.value !== judge.award"> → {{ judge.value.toFixed(1) }}</template></bdi
          >
        </h3>
      </template>
      <div class="findings">
        <button
          v-for="f in evidence"
          :key="f.article + '-' + f.tick"
          data-testid="evidence"
          :data-tick="f.tick"
          @click="emit('inspect', f)"
          :class="{ call: f.action }"
        >
          <Gavel v-if="f.action" :size="15" />
          <span
            >{{ label(f) }} <bdi dir="ltr">{{ measurement(f) }}</bdi></span
          >
          <b v-if="f.cap" dir="ltr">≤ {{ f.cap.toFixed(1) }}</b>
          <b v-if="f.cost || f.action === 'deduct'" dir="ltr"
            >−{{ (f.cost || result.deduction).toFixed(1) }}</b
          >
          <small dir="ltr">WA {{ f.article }}</small
          ><CirclePlay :size="18" />
        </button>
      </div>
      <p v-if="tip"><Lightbulb :size="16" />{{ tip }}</p>
    </section>
  </div>
</template>

<style scoped>
.placement {
  position: absolute;
  inset: 84px 0 0;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2;
  pointer-events: none;
}
.scorecard {
  pointer-events: auto;
  box-sizing: border-box;
  width: min(478px, 94%);
  max-height: calc(100% - 18px);
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  background: linear-gradient(148deg, #113859fa, #071e39fa 62%);
  box-shadow: 0 14px 48px #00173255;
  border: 1px solid #ffffff4d;
  border-radius: 22px;
  padding: 20px 22px;
  font-size: 14px;
  color: var(--pool-light);
}
header,
h3,
.stats span,
.math,
.findings button,
p {
  display: flex;
  align-items: center;
  gap: 8px;
}
header,
.math,
h3 {
  justify-content: space-between;
}
header strong {
  display: block;
  font-size: 40px;
  line-height: 1.12;
  color: var(--pool-action);
  letter-spacing: -0.03em;
}
header .failure,
.findings .call {
  color: #ffda96;
}
.stats {
  display: grid;
  justify-items: end;
  gap: 4px;
  font-size: 13px;
}
h3 {
  font-size: 14px;
  margin: 15px 0 8px;
  font-weight: 650;
  color: white;
  flex-wrap: wrap;
}
small {
  font-size: 12px;
  font-weight: 550;
  color: #bbd2e6;
}
button {
  cursor: pointer;
  touch-action: manipulation;
  border: 0;
  color: inherit;
  font: inherit;
  border-radius: 9px;
}
button:focus-visible {
  outline: 3px solid #ffbd4b;
  outline-offset: 2px;
}
.awards {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
}
.awards button {
  font-size: 18px;
  font-weight: 650;
  display: grid;
  padding: 7px 0 8px;
  gap: 3px;
  color: var(--pool-action);
  background: #26e1ce20;
}
.awards button.dropped {
  color: #b2c7dc;
  background: #ffffff0c;
}
.awards button[aria-pressed='true'] {
  box-shadow: inset 0 0 0 2px var(--pool-action);
  background: #33dbc934;
  color: white;
}
.awards button:hover,
.findings button:hover {
  background: #ffffff26;
}
s {
  text-decoration-thickness: 2px;
}
.math {
  font-size: 13px;
  flex-wrap: wrap;
  border-bottom: 1px solid #ffffff24;
  padding: 12px 0;
  gap: 4px;
}
.math b {
  color: white;
}
.findings {
  display: grid;
  gap: 5px;
  margin-top: 8px;
}
.findings button {
  padding: 9px 11px;
  background: #ffffff0e;
  text-align: start;
  min-height: 40px;
}
.findings span {
  flex: 1;
}
.findings b,
.findings small {
  white-space: nowrap;
}
.findings svg:last-child {
  color: var(--pool-action);
}
svg {
  flex-shrink: 0;
}
p {
  justify-content: center;
  color: var(--pool-cue);
  font-weight: 600;
  margin: 14px 0 0;
}
@media (max-width: 480px), (max-height: 620px) {
  .scorecard {
    padding: 14px;
    font-size: 13px;
    border-radius: 16px;
  }
  .awards {
    gap: 4px;
  }
  .awards button {
    font-size: 15px;
  }
  header strong {
    font-size: 33px;
  }
  .stats,
  .math {
    font-size: 12px;
  }
  .math {
    justify-content: center;
    column-gap: 12px;
  }
  h3 {
    margin: 10px 0 7px;
    font-size: 13px;
  }
  .findings button {
    gap: 6px;
    padding: 9px 8px;
  }
  p {
    margin-top: 9px;
  }
}
@media (max-height: 540px) {
  .placement {
    inset: 50px 0 0;
  }
}
</style>
