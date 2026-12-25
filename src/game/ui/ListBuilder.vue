<script setup>
import { computed, ref } from 'vue'
import { X } from '@lucide/vue'
import { events, validateList } from '../lists.js'
import DiveOrder from './DiveOrder.vue'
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
    <DiveOrder
      v-if="codes.length"
      v-model="drafts[event]"
      :event="event"
      :practice="!fixedEvent"
      :current="props.height === height ? current : null"
      @play="play"
    />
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
.list-top {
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
.sub {
  color: var(--fg-3);
}
.sub {
  margin: 0 0 10px;
}
.list-top button[aria-label] {
  width: 36px;
  padding: 0;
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
