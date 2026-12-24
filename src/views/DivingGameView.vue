<script setup>
import { ref, shallowRef, computed, nextTick, onMounted, onBeforeUnmount } from 'vue'
import {
  ListOrdered,
  CircleHelp,
  X,
  RotateCcw,
  Play,
  Pause,
  StepBack,
  StepForward,
  ZoomIn,
  ChevronRight,
  Timer,
  Trophy,
  Check,
  Repeat2,
  Video,
  ChevronsUp,
  FoldVertical,
} from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import LogoMark from '@/components/LogoMark.vue'
import { diveDescription } from '@/composables/useDiveLabel.js'
import { lookupDive } from '@/game/catalogue.js'
import { advancePractice, command, createRun, demonstration, replayAt, retryFlight } from '@/game/replay.js'
import { openingMeter, HZ, clamp, footwork } from '@/game/physics.js'
import { createScene } from '@/game/render/scene.js'
import { controls } from '@/game/input.js'
import ListBuilder from '@/game/ui/ListBuilder.vue'

const { t } = useI18n()
const gameText = (key) => t('game.' + key)
const canvas = ref(null)
const dialog = ref(null)
const builder = ref(null)
const popup = ref('')
const height = ref(3)
const speed = ref(0.25)
const mode = ref('ready')
const paused = ref(false)
const best = ref({ 3: 0, 10: 0 })
const waiting = ref(false)
const replayTick = ref(0)
const closeUp = ref(true)
const demo = ref(false)
let run = createRun(height.value)
const frame = shallowRef(run.frames[0])
const active = computed(() => mode.value === 'live' || mode.value === 'replay')
const dive = computed(() => lookupDive(height.value, '107B'))
const result = computed(() => frame.value.result)
const stage = computed(() => {
  const f = frame.value
  if (f.contactTick !== null || f.openTick !== null) return 'entry'
  if (f.driveTick !== null || f.phase === 'flight') return 'pike'
  return 'drive'
})
const hint = computed(() => {
  const f = frame.value
  if (stage.value === 'entry') return 'entry'
  if (stage.value === 'pike') return f.pressed && !waiting.value ? 'openHint' : 'pikeHint'
  return 'driveHint'
})
const progress = computed(() => {
  const s = frame.value
  if (stage.value === 'drive') {
    // Accelerate towards the bottom of the press. Both boards give the
    // same time in green, even though the run-ups have different lengths.
    const remaining = s.idealDrive - s.tick
    return remaining > 50 ? (0.45 * s.tick) / (s.idealDrive - 50) : clamp(0.8 - remaining * 0.007)
  }
  if (stage.value === 'pike') return clamp(((openingMeter(s) - 0.3) / 0.7) * 0.8)
  return 1
})
const steps = ['drive', 'pike']
const keys = ['Space', 'P']
const icons = [ChevronsUp, FoldVertical]
const index = computed(() => (stage.value === 'entry' ? steps.length : steps.indexOf(stage.value)))
const pad = controls(press, release, interrupt)
let lastTime = 0,
  anim,
  observer,
  renderer,
  reduced
function paint() {
  const time = reduced?.matches
    ? 0
    : mode.value === 'ready'
      ? performance.now() / 1000
      : frame.value.tick / HZ
  renderer?.draw(frame.value, time, mode.value === 'replay' && closeUp.value)
}
function restart(h = height.value) {
  pad.clear()
  height.value = h
  run = createRun(h)
  demo.value = false
  mode.value = 'ready'
  waiting.value = false
  paused.value = false
  replayTick.value = 0
  frame.value = run.frames[0]
  paint()
}
function sendInput(action) {
  command(run, action)
  frame.value = { ...run.state }
}
function press(action) {
  if (popup.value || paused.value || mode.value === 'replay') return false
  if (waiting.value) {
    if (action !== stage.value) return false
    waiting.value = false
    lastTime = performance.now()
    if (action === 'drive') return true
  }
  if (action === 'drive' && mode.value === 'ready') {
    mode.value = 'live'
    lastTime = performance.now()
    return true
  }
  if (mode.value !== 'live' || run.state.contactTick !== null) return false
  if (action === 'pike' && run.state.openTick === null) {
    sendInput('pike')
    return true
  }
  return false
}
function release(action) {
  if (mode.value === 'live' && !paused.value) sendInput(action === 'drive' ? 'driveUp' : 'open')
}
function pointer(event, action) {
  if (event.button !== 0) return
  event.currentTarget.setPointerCapture(event.pointerId)
  pad.down(event.pointerId, action)
}
function interrupt() {
  if (!active.value || paused.value) return
  paused.value = true
  // A cancelled touch or focus change discards the physical press. Re-arm
  // the same pad on resume so time cannot run on with a stuck button.
  if (mode.value === 'live' && (stage.value === 'drive' || frame.value.pressed)) waiting.value = true
  pad.clear()
}
function resume() {
  lastTime = performance.now()
  paused.value = false
}
function togglePause() {
  if (paused.value) resume()
  else interrupt()
}
// Pointer selection must not redirect the next Space press to the height
// switch. Leave focus in place for users navigating controls with Tab.
function pointerFocus(e) {
  if (e.detail > 0) e.target.closest('button')?.blur()
}
function keyboard(e) {
  if (popup.value || e.altKey || e.ctrlKey || e.metaKey) return
  if (e.target.closest('select,input,textarea')) return
  if (e.code === 'Space' && e.target.closest('button:not(.pad)')) return
  if (!['Space', 'KeyP', 'KeyR', 'KeyD', 'Escape'].includes(e.code)) return
  e.preventDefault()
  if (e.repeat) return
  if (e.code === 'KeyR') {
    restart()
    return
  }
  if (e.code === 'Escape') {
    togglePause()
    return
  }
  if (paused.value) {
    if (e.code === 'Space') {
      if (mode.value === 'replay' && replayTick.value >= run.state.tick) replay()
      else resume()
    }
    return
  }
  if (mode.value === 'review' && e.code === 'Space') restart()
  if (mode.value === 'replay') {
    if (e.code === 'Space') togglePause()
    return
  }
  const primary = stage.value
  pad.down(e.code, e.code === 'KeyP' ? 'pike' : e.code === 'KeyD' ? 'drive' : primary)
}
function keyup(e) {
  pad.up(e.code)
}
function hidden() {
  if (document.hidden) interrupt()
}
function loop(now) {
  const dt = Math.max(0, (now - lastTime) / 1000)
  if (active.value && !paused.value && !waiting.value) {
    lastTime = now
    if (dt > 0.35) interrupt()
    else if (mode.value === 'live') {
      const s = run.state
      advancePractice(run, dt, speed.value)
      frame.value = run.frames.at(-1)
      if (s.phase === 'done') {
        mode.value = 'review'
        best.value[s.height] = Math.max(best.value[s.height], s.result.points)
        pad.clear()
      }
    } else {
      replayTick.value = Math.min(run.state.tick, replayTick.value + dt * HZ * speed.value)
      frame.value = replayAt(run, replayTick.value)
      if (replayTick.value >= run.state.tick) paused.value = true
    }
    paint()
  } else if (mode.value === 'ready' && !reduced.matches && now - lastTime > 40) {
    lastTime = now
    paint()
  }
  anim = requestAnimationFrame(loop)
}
function toggleZoom() {
  closeUp.value = !closeUp.value
  paint()
}
function watchDive() {
  if (mode.value !== 'ready') return
  demo.value = true
  run = demonstration(height.value)
  replay()
}
function replay() {
  mode.value = 'replay'
  replayTick.value = 0
  frame.value = run.frames[0]
  resume()
}
function seekDrive() {
  const { launchTick, height } = run.state
  scrub(launchTick - footwork(height).throwTicks - 2)
}
function scrub(tick) {
  paused.value = true
  replayTick.value = Math.max(0, Math.min(run.state.tick, Math.round(tick)))
  frame.value = replayAt(run, replayTick.value)
  paint()
}
function closeReplay() {
  if (demo.value) return restart()
  mode.value = 'review'
  paused.value = false
  frame.value = run.frames.at(-1)
  paint()
}
function sameLaunch() {
  waiting.value = true
  run = retryFlight(run)
  frame.value = run.frames.at(-1)
  mode.value = 'live'
  resume()
  paint()
}
async function show(name) {
  interrupt()
  popup.value = name
  await nextTick()
  if (name === 'lists') builder.value.edit()
  dialog.value.showModal()
}
function hide() {
  dialog.value.close()
  popup.value = ''
}
function saveList(h) {
  hide()
  if (h !== height.value) restart(h)
}
onMounted(() => {
  reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  closeUp.value = !reduced.matches
  renderer = createScene(canvas.value, run.log.seed)
  observer = new ResizeObserver(() => {
    renderer.resize()
    paint()
  })
  observer.observe(canvas.value)
  window.addEventListener('keydown', keyboard)
  window.addEventListener('keyup', keyup)
  window.addEventListener('blur', interrupt)
  document.addEventListener('visibilitychange', hidden)
  anim = requestAnimationFrame(loop)
})
onBeforeUnmount(() => {
  cancelAnimationFrame(anim)
  observer?.disconnect()
  window.removeEventListener('keydown', keyboard)
  window.removeEventListener('keyup', keyup)
  window.removeEventListener('blur', interrupt)
  document.removeEventListener('visibilitychange', hidden)
})
</script>

<template>
  <main class="diving-game" @click.capture="pointerFocus">
    <header class="game-nav">
      <RouterLink to="/" class="game-logo" aria-label="DivingHQ">
        <LogoMark :size="32" /><span>DIVING<em>HQ</em></span>
      </RouterLink>
      <div class="switch heights">
        <button
          v-for="h in [3, 10]"
          :key="h"
          :data-testid="'height-' + h"
          :aria-pressed="height === h"
          @click="restart(h)"
        >
          <svg
            viewBox="0 0 26 20"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path v-if="h === 3" d="M2 14V9h6v5M1 9h22M10 9v4" />
            <path v-else d="M3 14V3h16v3H8v8M7 10h7v3" />
            <path d="M1 17q3-3 6 0t6 0 6 0 6 0" />
          </svg>
          <span>{{ h === 3 ? $msg('3m Springboard') : $msg('10m Platform') }}</span>
          <b>{{ h }} m</b>
        </button>
      </div>
      <div class="utilities">
        <button :aria-label="$msg('Dive lists')" @click="show('lists')">
          <ListOrdered /><span>{{ $msg('Dive lists') }}</span>
        </button>
        <button :aria-label="$t('game.help')" v-tip:bottom="$t('game.help')" @click="show('help')">
          <CircleHelp />
        </button>
      </div>
    </header>

    <section class="arena" :aria-label="$t('game.title')">
      <canvas ref="canvas" :aria-label="diveDescription(dive)" />
      <div class="overlay">
        <div class="identity">
          <div>
            <strong>107B</strong
            ><span
              >DD <b data-testid="dd">{{ dive.dd.toFixed(1) }}</b></span
            >
          </div>
          <h1>{{ diveDescription(dive) }}</h1>
        </div>
        <div class="tools">
          <div class="switch speeds" role="group" :aria-label="$t('game.speed')">
            <Timer :size="18" />
            <button v-for="n in [0.25, 0.5, 1]" :key="n" :aria-pressed="speed === n" @click="speed = n">
              {{ n }}×
            </button>
          </div>
          <button
            class="square"
            v-if="mode === 'live'"
            :aria-label="paused ? $msg('Resume') : $t('game.pause')"
            @click="togglePause"
          >
            <Play v-if="paused" /><Pause v-else />
          </button>
          <button
            class="square"
            data-testid="reset"
            :aria-label="$msg('Reset')"
            v-tip:bottom="$msg('Reset') + ' (R)'"
            @click="restart()"
          >
            <RotateCcw />
          </button>
        </div>
      </div>
      <div v-if="paused && mode === 'live' && !popup" class="pause">
        <button class="action primary" @click="resume"><Play :size="19" />{{ $msg('Resume') }}</button>
      </div>
      <div v-if="mode === 'review'" class="scorecard" data-testid="result" role="status">
        <div class="summary">
          <div>
            <p>{{ $t('game.estimate') }}</p>
            <strong>{{ result.points.toFixed(2) }}</strong>
          </div>
          <div class="stats">
            <span><Trophy :size="15" /> {{ $msg('Best') }} {{ best[height].toFixed(2) }}</span>
            <span v-if="Math.abs(result.error) > 180">{{ result.turns.toFixed(2) }} / 3½ ↻</span>
            <span v-else
              >{{ $t('game.entry') }} {{ result.error > 0 ? '+' : '' }}{{ Math.round(result.error) }}°</span
            >
          </div>
        </div>
        <div class="marks">
          <span v-for="slot in result.slots" :key="slot.judge_number" :class="{ dropped: slot.dropped }">{{
            slot.value.toFixed(1)
          }}</span>
        </div>
        <div class="analysis">
          <span v-if="result.failed">{{ $msg('Failed dive') }} · </span>{{ gameText(result.hint) }}
        </div>
      </div>
      <div v-if="mode === 'ready' || mode === 'live'" class="coach" :class="{ quiet: paused }">
        <div class="instruction" aria-live="polite">
          <span class="step" v-if="index < steps.length">{{ index + 1 }}</span>
          {{ gameText(hint) }}
        </div>
        <div v-if="index < 2" class="meter" dir="ltr">
          <div class="fill" :style="{ width: progress * 100 + '%' }"></div>
          <div class="target" :class="{ narrow: index === 1 }"></div>
          <i :style="{ left: progress * 100 + '%' }"></i>
        </div>
      </div>
      <div v-else-if="mode === 'replay'" class="replay-status">
        <button class="square" :aria-label="$t('game.zoom')" :aria-pressed="closeUp" @click="toggleZoom">
          <ZoomIn />
        </button>
        {{ (replayTick / HZ).toFixed(2) }} s
        <button class="seek-entry" @click="seekDrive">{{ $t('game.drive') }}</button>
        <button class="seek-entry" @click="scrub(run.state.contactTick)">{{ $t('game.entry') }}</button>
        <span v-if="result">{{ gameText(result.hint) }}</span>
      </div>
    </section>

    <footer class="deck">
      <div class="controls" v-if="mode === 'ready' || mode === 'live'">
        <button
          v-for="(action, i) in steps"
          :key="action"
          class="pad action"
          :data-testid="action"
          :class="{
            primary: stage === action,
            held:
              !waiting &&
              ((action === 'drive' && stage === 'drive' && mode === 'live') ||
                (action === 'pike' && frame.pressed)),
          }"
          :disabled="paused || action !== stage"
          @pointerdown.prevent="pointer($event, action)"
          @pointerup.prevent="pad.up($event.pointerId)"
          @pointercancel="pad.cancel($event.pointerId)"
          @lostpointercapture="pad.cancel($event.pointerId)"
          @contextmenu.prevent
          @keydown.enter.prevent="!$event.repeat && pad.down('Enter', action)"
          @keyup.enter.prevent="pad.up('Enter')"
        >
          <Check v-if="i < index" :size="22" /><component v-else :is="icons[i]" :size="23" />
          <span>{{ action === 'pike' ? $msg('Pike') : gameText(action) }}</span
          ><kbd>{{ keys[i] }}</kbd>
        </button>
        <button class="action" :disabled="mode !== 'ready'" @click="watchDive" data-testid="demo">
          <Play :size="21" />{{ $t('game.demo') }}
        </button>
      </div>
      <div v-else-if="mode === 'review'" class="controls review">
        <button class="action" @click="replay"><Video />{{ $t('game.replay') }}</button>
        <button class="action" @click="sameLaunch"><Repeat2 />{{ $t('game.again') }}</button>
        <button class="action primary" @click="restart()"><RotateCcw />{{ $t('common.retry') }}</button>
      </div>
      <div v-else class="controls timeline">
        <button
          class="square"
          :aria-label="paused ? $msg('Resume') : $t('game.pause')"
          @click="replayTick >= run.state.tick ? replay() : togglePause()"
        >
          <Play v-if="paused" /><Pause v-else />
        </button>
        <button class="square" :aria-label="$t('game.replay') + ' −'" @click="scrub(replayTick - 1)">
          <StepBack />
        </button>
        <input
          type="range"
          min="0"
          :max="run.state.tick"
          :value="replayTick"
          :aria-label="$t('game.replay')"
          @input="scrub(+$event.target.value)"
        />
        <button class="square" :aria-label="$t('game.replay') + ' +'" @click="scrub(replayTick + 1)">
          <StepForward />
        </button>
        <button
          class="square"
          data-testid="close-replay"
          :aria-label="$t('common.close')"
          @click="closeReplay"
        >
          <X />
        </button>
      </div>
    </footer>
    <dialog
      ref="dialog"
      :aria-label="popup === 'lists' ? $msg('Dive lists') : $t('game.help')"
      @cancel.prevent="hide"
    >
      <ListBuilder
        v-show="popup === 'lists'"
        ref="builder"
        :height="height"
        @save="saveList"
        @cancel="hide"
      />
      <div v-if="popup === 'help'" class="help">
        <h2>{{ $t('game.help') }}</h2>
        <p>{{ $t('game.only') }}</p>
        <div v-for="(key, i) in ['driveHint', 'pikeHint', 'openHint']" :key="key">
          <ChevronRight :size="18" /><span>{{ gameText(key) }}</span
          ><kbd>{{ i === 1 || i === 2 ? 'P' : 'Space' }}</kbd>
        </div>
        <button class="btn btn-primary" @click="hide">{{ $t('common.close') }}</button>
      </div>
    </dialog>
  </main>
</template>

<style scoped src="../game/ui/practice.css"></style>
