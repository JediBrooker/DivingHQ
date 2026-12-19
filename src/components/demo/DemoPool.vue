<script setup>
import { ref, watch } from 'vue'
import LivePoolCard from '@/components/control/LivePoolCard.vue'

const props = defineProps({
  game: { type: Object, required: true },
  focused: Boolean,
  held: Boolean,
  paused: Boolean,
})
const emit = defineEmits(['focus', 'dialog'])
const card = ref(null)
// Only the connectivity indicators and hold listeners are needed by the card.
// No transport, persistence or account is created for a practice event.
const localSocket = { connected: true, isConnected: ref(true), on() {}, off() {} }
const game = props.game

watch(() => props.paused, paused => {
  if (paused) card.value?.cancelAutoAdvance()
})
watch(() => game.collecting && game.controlled && !props.held && !props.paused, (running, _, cleanup) => {
  if (!running) return
  const timer = setInterval(game.receiveMark, 340)
  cleanup(() => clearInterval(timer))
})

function advance() {
  if (props.held || props.paused || !game.controlled || !game.pool.advanceArmed) return
  if (game.last) emit('dialog', 'finish')
  else game.advance()
}
</script>

<template>
  <div class="demo-pool" :class="{ observing: !game.controlled }" @click.capture="emit('focus')">
    <LivePoolCard ref="card" :key="String(game.controlled)" :event="game.event" :pool="game.pool"
                  :focused="focused" :total-judges="game.event.number_of_judges" :socket="localSocket"
                  :queue-socket-action="game.action" :persist-auto-advance="false" :can-progress="game.controlled"
                  @take-control="game.controlled = true" @release-control="game.controlled = false"
                  @advance="advance" @skip="emit('dialog', 'skip')">
      <template #panel>
        <div v-if="game.controlled && !held" class="simulation">
          <button v-if="!game.pool.advanceArmed" class="btn btn-primary" :disabled="game.collecting" @click="game.collecting = true">
            {{ $t('home.demo.collect') }}
          </button>
          <button v-else class="btn btn-ghost" @click="emit('dialog', 'publish')">{{ $t('home.demo.publish') }}</button>
          <button class="btn btn-ghost" :aria-pressed="game.pool.judgeTiles[2].signaled" @click="game.signal">
            J3 · {{ game.pool.judgeTiles[2].signaled ? $t('user_manager.clear_filter') : $t('judge.signal_referee') }}
          </button>
        </div>
        <p v-if="game.pool.refereeCall" role="status">{{ $t('role.referee') }} · {{ game.pool.refereeCall.call === 'cap' ? '≤ 2.0' : '0.0' }}</p>
      </template>
    </LivePoolCard>
  </div>
</template>

<style scoped>
.demo-pool { min-width: 0; }
.observing :deep(.cv2-ref), .observing :deep(.cv2-pool-hold) { display: none; }
.simulation { display: flex; flex-wrap: wrap; gap: .5rem; margin-bottom: .75rem; }
.simulation .btn { flex: 1 1 auto; font-size: 13px; min-height: 40px; padding: .5rem; white-space: normal; }
.simulation [aria-pressed="true"] { border-color: var(--amber); }
.demo-pool :deep(.cv2-tiles) { grid-template-columns: repeat(5, minmax(0, 1fr)); }
.demo-pool :deep(.cv2-pool-head), .demo-pool :deep(.cv2-live-head) { flex-wrap: wrap; }
.demo-pool :deep(.cv2-pool-hold), .demo-pool :deep(.cv2-ref button) { min-height: 36px; }
@media (max-width: 520px) {
  .demo-pool :deep(.cv2-pool) { padding: .75rem; }
  .demo-pool :deep(.cv2-primary) { padding-inline: .5rem; white-space: normal; }
  .demo-pool :deep(.cv2-live-head) { gap: .35rem; }
}
</style>
