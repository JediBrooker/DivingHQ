<script setup>
// Shared by the practice lists, competition entry, and stage changes.
import { computed } from 'vue'
import { ArrowUp, ArrowDown, Check, Play } from '@lucide/vue'
import { events, validateList } from '../lists.js'
import { catalogue, lookupDive } from '../catalogue.js'
import { diveDescription } from '../../composables/useDiveLabel.js'
import { uiText } from '../../lib/copy.js'

const props = defineProps({ event: String, current: String, practice: Boolean, compact: Boolean })
const emit = defineEmits(['play'])
const codes = defineModel({ required: true })
const info = computed(() => validateList(props.event, codes.value))
const height = computed(() => events[props.event].height)
const options = computed(() => catalogue.filter((row) => row.height === height.value))
const missingGroup = computed(() => info.value.groupShortfall > info.value.unavailable.length)
const names = computed(() => [
  '',
  uiText('Forward'),
  uiText('Back'),
  uiText('Reverse'),
  uiText('Inward'),
  uiText('Twisting'),
  uiText('Armstand'),
])
function move(i, delta) {
  const list = [...codes.value]
  const [code] = list.splice(i, 1)
  list.splice(i + delta, 0, code)
  codes.value = list
}
function choose(i, code) {
  const list = [...codes.value]
  list[i] = code
  codes.value = list
}
</script>

<template>
  <div :class="{ compact }">
    <div
      v-for="(code, i) in codes"
      :key="i"
      class="row"
      :class="{ fixed: !practice, bad: info.duplicates.includes(i) }"
    >
      <button
        v-if="practice"
        class="start"
        :class="{ selected: current === code }"
        :aria-label="$t('game.play', { code })"
        v-tip="$t('game.play', { code })"
        @click="emit('play', code)"
      >
        <Play :size="16" fill="currentColor" />
      </button>
      <b v-if="compact" class="round">{{ i + 1 }}</b>
      <div>
        <select
          :value="code"
          @change="choose(i, $event.target.value)"
          class="select"
          :aria-label="$msg('Dive') + ' ' + (i + 1)"
        >
          <option v-if="compact" value="" disabled>{{ $msg('Dive') }} {{ i + 1 }}</option>
          <option v-for="row in options" :key="row.code" :value="row.code">
            {{ row.code }} · {{ compact ? 'DD ' + row.dd.toFixed(1) + ' · ' : '' }}{{ diveDescription(row) }}
          </option>
        </select>
        <small v-if="!compact && code"
          >{{ i + 1 }} · {{ names[lookupDive(height, code).group] }} · DD
          {{ lookupDive(height, code).dd.toFixed(1) }}</small
        >
      </div>
      <button class="btn btn-ghost" :disabled="!i" :aria-label="$t('game.up')" @click="move(i, -1)">
        <ArrowUp :size="17" />
      </button>
      <button
        class="btn btn-ghost"
        :disabled="i === codes.length - 1"
        :aria-label="$t('game.down')"
        @click="move(i, 1)"
      >
        <ArrowDown :size="17" />
      </button>
    </div>
    <div class="totals">
      <div v-if="info.duplicates.length || missingGroup" role="alert">
        <div v-if="info.duplicates.length">{{ $t('game.duplicate') }}</div>
        <div v-if="missingGroup">
          {{ $t('game.groups') }} · {{ info.missing.map((g) => names[g]).join(', ') }}
        </div>
      </div>
      <Check v-else-if="info.valid" :size="18" />
      <small v-else>{{ codes.length - info.unavailable.length }} / {{ codes.length }}</small>
      <b
        >{{ $msg('Total') }} DD <span data-testid="sum">{{ info.dd.toFixed(1) }}</span></b
      >
    </div>
  </div>
</template>

<style scoped>
.totals {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
small {
  color: var(--fg-3);
}
.row {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 4px;
  padding: 6px 0;
  border-top: 1px solid var(--border);
}
.row.fixed {
  grid-template-columns: minmax(0, 1fr) auto auto;
}
.start {
  display: grid;
  place-items: center;
  padding: 0;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  color: var(--accent);
  background: var(--surface-2);
  border: 1px solid var(--border);
  cursor: pointer;
}
.start.selected,
.start:hover {
  color: var(--fg-on-accent);
  background: var(--accent);
}
.row .btn {
  width: 36px;
  padding: 0;
}
.row select {
  text-overflow: ellipsis;
  width: 100%;
  font-size: 14px;
}
.row small {
  display: block;
  padding: 2px 8px 0;
}
.bad select {
  border-color: var(--danger-solid);
}
.totals {
  padding: 10px 0 16px;
  color: var(--ok-fg);
}
.totals b {
  white-space: nowrap;
  color: var(--fg);
}
[role='alert'] {
  color: var(--danger-fg);
  font-size: 13px;
}

.round {
  text-align: center;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--fg-3);
}
.compact .row {
  grid-template-columns: 22px minmax(0, 1fr) auto auto;
  padding: 4px 0;
}
.compact .totals {
  padding: 8px 0 0;
}
.compact .row select {
  padding-block: 6px;
  min-height: 36px;
}
.compact .row .btn {
  min-height: 36px;
}
</style>
