<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { demonstration, replayAt } from '../replay.js'
import { createScene } from '../render/scene.js'
import { HZ } from '../physics.js'

const props = defineProps({ dive: Object })
const canvas = ref(null)
const failed = ref(false)
let frame
onMounted(() => {
  const run = demonstration(props.dive.height, props.dive.code)
  const scene = createScene(canvas.value, run.log.seed)
  if (!scene) {
    failed.value = true
    return
  }
  const start = performance.now()
  function paint(now) {
    const tick = Math.min(run.state.tick, (Math.max(0, now - start) * HZ) / 1000)
    scene.resize()
    scene.draw(replayAt(run, tick), tick / HZ)
    if (tick < run.state.tick) frame = requestAnimationFrame(paint)
  }
  frame = requestAnimationFrame(paint)
})
onBeforeUnmount(() => cancelAnimationFrame(frame))
</script>

<template>
  <p v-if="failed" role="alert">{{ $t('game.viewLost') }}</p>
  <canvas v-else ref="canvas" :aria-label="$t('game.demo', { code: dive.code })" />
</template>
