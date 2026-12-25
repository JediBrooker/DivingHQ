<script setup>
import { computed, ref } from 'vue'
import { ArrowUp, ArrowDown, Check, Play, X } from '@lucide/vue'
import { events, validateList } from '../lists.js'
import { catalogue, lookupDive } from '../catalogue.js'
import { diveDescription } from '../../composables/useDiveLabel.js'
import { uiText } from '../../lib/copy.js'

const props = defineProps({ height: Number, current: String, fixedEvent: String, locked: Boolean })
const emit = defineEmits(['save', 'cancel', 'play'])
const event = ref('w3')
const saved = Object.fromEntries(Object.entries(events).map(([k, v]) => [k, [...v.preset]]))
const drafts = ref({})
let resumeDraft = false
function play(code) {
  // Trying a substitution should leave the edited list available to save.
  resumeDraft = true
  emit('play', height.value, code)
}
function edit(initial) {
  if (props.fixedEvent) {
    event.value = props.fixedEvent
    drafts.value = { [props.fixedEvent]: [...initial] }
    return
  }
  event.value = event.value[0] + props.height
  if (resumeDraft) {
    resumeDraft = false
    return
  }
  drafts.value = Object.fromEntries(Object.entries(saved).map(([id, codes]) => [id, [...codes]]))
}
defineExpose({ edit, saved, event })
const codes = computed(() => drafts.value[event.value] || [])
const info = computed(() => validateList(event.value, codes.value))
const height = computed(() => events[event.value].height)
const options = computed(() => catalogue.filter((row) => row.height === height.value))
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
  const [code] = codes.value.splice(i, 1)
  codes.value.splice(i + delta, 0, code)
}
function save() {
  if (props.locked || !info.value.valid) return
  for (const [id, list] of Object.entries(drafts.value)) {
    if (validateList(id, list).valid) saved[id] = [...list]
  }
  emit('save', height.value, codes.value)
}
</script>

<template>
  <div class="builder">
    <div class="list-top">
      <h2>{{ $msg('Dive lists') }}</h2>
      <button class="btn btn-ghost" :aria-label="$t('common.close')" @click="emit('cancel')">
        <X :size="18" />
      </button>
    </div>
    <div v-if="!fixedEvent" class="events">
      <button
        v-for="(option, id) in events"
        :key="id"
        class="btn btn-ghost"
        :data-testid="id"
        :aria-pressed="event === id"
        @click="event = id"
      >
        {{ $t(id[0] === 'w' ? 'records.women' : 'records.men') }} · {{ option.height }} m
      </button>
    </div>
    <p v-if="!fixedEvent" class="sub">{{ $t('game.choose') }}</p>
    <div
      v-for="(code, i) in codes"
      :key="i"
      class="row"
      :class="{ fixed: fixedEvent, bad: info.duplicates.includes(i) }"
    >
      <button
        v-if="!fixedEvent"
        class="start"
        :class="{ selected: props.height === height && current === code }"
        :aria-label="$t('game.play', { code })"
        v-tip="$t('game.play', { code })"
        @click="play(code)"
      >
        <Play :size="16" fill="currentColor" />
      </button>
      <div>
        <select v-model="codes[i]" class="select" :aria-label="$msg('Dive') + ' ' + (i + 1)">
          <option v-for="row in options" :key="row.code" :value="row.code">
            {{ row.code }} · {{ diveDescription(row) }}
          </option>
        </select>
        <small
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
      <div v-if="!info.valid" role="alert">
        <div v-if="info.duplicates.length">{{ $t('game.duplicate') }}</div>
        <div v-if="info.groupShortfall">
          {{ $t('game.groups') }} · {{ info.missing.map((g) => names[g]).join(', ') }}
        </div>
      </div>
      <Check v-else :size="18" />
      <b
        >{{ $msg('Total') }} DD <span data-testid="sum">{{ info.dd.toFixed(1) }}</span></b
      >
    </div>
    <div class="list-top">
      <button class="btn btn-ghost" @click="drafts[event] = [...events[event].preset]">
        {{ $msg('Reset') }}
      </button>
      <button class="btn btn-primary" :disabled="locked || !info.valid" @click="save">
        {{ $msg('Save dive list') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.builder {
  padding: 20px;
  color: var(--fg);
}
.list-top,
.totals {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.events {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  margin: 16px 0 10px;
}
.events button {
  font-size: 13px;
  padding: 8px;
  white-space: normal;
}
.events button[aria-pressed='true'] {
  background: var(--accent);
  color: var(--fg-on-accent);
  border-color: var(--accent);
}
.sub,
small {
  color: var(--fg-3);
}
.sub {
  margin: 0 0 10px;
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
.row .btn,
.list-top button[aria-label] {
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
@media (max-width: 620px) {
  .events {
    grid-template-columns: repeat(2, 1fr);
  }
  .builder {
    padding: 12px;
  }
}
</style>
