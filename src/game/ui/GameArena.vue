<script setup>
import { ref, shallowRef, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue'
import {
  Trophy,
  ListOrdered,
  ChevronDown,
  Rotate3D,
  Orbit,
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
  ClipboardList,
  Check,
  Repeat2,
  Video,
  ChevronsUp,
  FoldVertical,
  UnfoldVertical,
} from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { uiText } from '@/lib/copy.js'
import LogoMark from '@/components/LogoMark.vue'
import { diveDescription } from '@/composables/useDiveLabel.js'
import { useReducedMotion } from '@/composables/useReducedMotion.js'
import { twistMeter, twistTolerance } from '@/game/rotation.js'
import { catalogue, lookupDive } from '@/game/catalogue.js'
import {
  advancePractice,
  command,
  createRun,
  demonstration,
  replayAt,
  restartDive,
  retryFlight,
} from '@/game/replay.js'
import { openingMeter, HZ, clamp } from '@/game/physics.js'
import { createScene } from '@/game/render/scene.js'
import { controls } from '@/game/input.js'
import Competition from '@/game/ui/Competition.vue'
import {
  checkDelay,
  currentTurn,
  finishPlayer,
  gap,
  playerDive,
  record,
  restoreCompetition,
  saveCompetition,
  table,
  warningAfter,
} from '@/game/competition.js'
import { events } from '@/game/lists.js'
import { rivalDive } from '@/game/opponents.js'
import Scorecard from '@/game/ui/Scorecard.vue'
import ListBuilder from '@/game/ui/ListBuilder.vue'

const props = defineProps({ arcade: Object })
const emit = defineEmits(['menu', 'next', 'scored'])
const { t } = useI18n()
function gameText(key, shape = shapeName.value) {
  if (key === 'twistLater' || key === 'twistEarlier') {
    const degrees = Math.round(frame.value.result.twistError)
    return (
      t('game.twist') +
      ' ' +
      (degrees > 0 ? '+' : '') +
      degrees +
      '° · ' +
      t('game.openHint', { shape: t('game.twist') })
    )
  }
  return t('game.' + key, { shape })
}
const canvas = ref(null)
const unavailable = ref(false)
const retryView = ref(null)
const dialog = ref(null)
const builder = ref(null)
const popup = ref('')
const height = ref(3)
const speed = ref(0.25)
const mode = ref('ready')
const paused = ref(false)
const best = ref({})
const code = ref('107B')
const bestKey = computed(() => height.value + '-' + code.value)
const options = computed(() => catalogue.filter((row) => row.height === height.value))
const orbit = ref(false)
const waiting = ref(false)
const replayTick = ref(0)
const { prefersReducedMotion } = useReducedMotion()
const closeUp = ref(!prefersReducedMotion.value)
const demo = ref(false)
let run = createRun(height.value)
const footage = shallowRef(null)
let returnToScore = false
const frame = shallowRef(run.frames[0])
const active = computed(() => mode.value === 'live' || mode.value === 'replay')
const dive = computed(() => lookupDive(height.value, code.value))
const shape = computed(() => (dive.value.position === 'C' ? 'tuck' : 'pike'))
const shapeName = computed(() => (shape.value === 'tuck' ? t('game.tuck') : uiText('Pike')))
const steps = computed(() =>
  dive.value.halfTwists ? ['drive', 'twist', 'open'] : ['drive', shape.value],
)
const labels = computed(() => ({
  drive: t('game.drive'),
  twist: t('game.twist'),
  open: t('game.openBody'),
  [shape.value]: shapeName.value,
}))
const keys = { drive: 'Space', twist: 'J / Z', open: 'K / X', pike: 'K / X', tuck: 'K / X' }
// Each hand gets two adjacent keys. Resolve the shape from the declared
// dive and keep the old shortcuts for players with muscle memory.
const shortcuts = {
  KeyJ: 'twist', KeyZ: 'twist', KeyK: 'shape', KeyX: 'shape',
  KeyD: 'drive', KeyP: 'pike', KeyT: 'tuck', ShiftLeft: 'twist', ShiftRight: 'twist',
}
const icons = { drive: ChevronsUp, twist: Orbit, open: UnfoldVertical, pike: FoldVertical, tuck: FoldVertical }
// A slide or a pre-held key keeps the continuous gesture until the player lets go.
const holdingOpen = ref(false)
const result = computed(() => frame.value.result)
const resultHint = computed(() => {
  const key = result.value?.hint
  if (!key) return ''
  if (dive.value.halfTwists && ['openHint', 'pikeHint'].includes(key)) return t('game.tapOpen')
  return gameText(key)
})
const stage = computed(() => {
  const f = frame.value
  if (f.contactTick !== null || f.openTick !== null) return 'entry'
  if (f.driveTick !== null || f.phase === 'flight') {
    if (f.twistTarget) return f.squareTick === null ? 'twist' : 'open'
    return shape.value
  }
  return 'drive'
})
const standing = computed(() => frame.value.plan.dipTick != null)
const driveHint = computed(() => (standing.value ? t('game.standingHint') : t('game.driveHint')))
const hint = computed(() => {
  const f = frame.value
  if (stage.value === 'entry') return t('game.entry')
  if (stage.value === 'drive') return driveHint.value
  if (stage.value === 'twist')
    return gameText(f.twisting && !waiting.value ? 'openHint' : 'pikeHint', t('game.twist'))
  if (stage.value === 'open')
    return holdingOpen.value ? t('game.openHint', { shape: labels.value.open }) : t('game.tapOpen')
  return gameText(f.pressed && !waiting.value ? 'openHint' : 'pikeHint')
})
const twistZone = computed(() => {
  if (stage.value !== 'twist') return
  const halfWidth = (80 * twistTolerance) / frame.value.twistTarget
  return { insetInline: `${80 - halfWidth}% ${20 - halfWidth}%` }
})
const progress = computed(() => {
  const s = frame.value
  if (stage.value === 'drive') {
    // Accelerate towards the bottom of the press. Both boards give the
    // same time in green, even though the run-ups have different lengths.
    const remaining = s.idealDrive - s.tick
    return remaining > 50 ? (0.45 * s.tick) / (s.idealDrive - 50) : clamp(0.8 - remaining * 0.007)
  }
  if (stage.value === 'twist') return clamp(twistMeter(s, HZ) * 0.8)
  if (stage.value === 'open' || stage.value === shape.value)
    return clamp(((openingMeter(s) - 0.3) / 0.7) * 0.8)
  return 1
})
const index = computed(() =>
  stage.value === 'entry' ? steps.value.length : steps.value.indexOf(stage.value),
)
const prepared = ref('')
const nextPad = computed(() => {
  if (mode.value !== 'live' || paused.value || waiting.value) return
  if (stage.value === 'drive' || (stage.value === 'twist' && frame.value.twisting))
    return steps.value[index.value + 1]
})
const pad = controls(press, release, interrupt, (action) => (prepared.value = action))
let lastTime = 0,
  anim,
  observer,
  renderer
function paint() {
  const time = prefersReducedMotion.value
    ? 0
    : mode.value === 'ready'
      ? performance.now() / 1000
      : frame.value.tick / HZ
  renderer?.draw(
    frame.value,
    time,
    mode.value === 'replay' && closeUp.value,
    mode.value === 'replay' && orbit.value,
    standing.value && (!turn.value || props.arcade) && !prefersReducedMotion.value && mode.value !== 'replay',
  )
}
// Competition checkpoints contain completed turns, never practice bests.
// Keep the practice run aside while an athlete has the arena.
const meet = ref(props.arcade ?? restoreCompetition())
const turn = ref(null)
const noSave = ref(false)
const signal = ref(false)
const seconds = ref(null)
const player = computed(() => table(meet.value).find((r) => r.id === 0))
const margin = computed(() => gap(meet.value))
const stageTitle = computed(
  () =>
    ({ preliminary: uiText('Preliminary'), semi: uiText('Semi-Final'), final: uiText('Final') })[
      meet.value.stage
    ],
)
let practice, signalAt, hiddenAt
function checkpoint() {
  if (props.arcade) emit('scored')
  else noSave.value = !saveCompetition(meet.value)
}
function takeTurn() {
  hide()
  pad.clear()
  practice = {
    run,
    frame: frame.value,
    mode: mode.value,
    demo: demo.value,
    speed: speed.value,
    returnToScore,
  }
  const m = meet.value
  const t = currentTurn(m)
  turn.value = t
  run = t.id ? rivalDive(m, t) : playerDive(m)
  height.value = events[m.event].height
  code.value = t.code
  speed.value = 1
  demo.value = false
  paused.value = false
  waiting.value = false
  returnToScore = true
  footage.value = null
  mode.value = 'ready'
  frame.value = run.frames[0]
  if (t.id) {
    record(m, t.key, run.state.result.points100)
    checkpoint()
    replay()
  } else {
    signalAt = performance.now() + (props.arcade ? 0 : 750)
    signal.value = !!props.arcade
    seconds.value = null
  }
  paint()
}
function toStandings() {
  pad.clear()
  turn.value = null
  run = practice.run
  frame.value = practice.frame
  height.value = run.state.height
  code.value = run.state.code
  mode.value = practice.mode
  demo.value = practice.demo
  speed.value = practice.speed
  returnToScore = practice.returnToScore
  paused.value = false
  footage.value = null
  paint()
  show('cup')
}
function finish() {
  const s = run.state
  frame.value = { ...s }
  mode.value = 'review'
  if (turn.value) {
    finishPlayer(meet.value, turn.value.key, run)
    checkpoint()
  } else if (s.result.points != null)
    best.value[bestKey.value] = Math.max(best.value[bestKey.value] || 0, s.result.points)
  pad.clear()
}
function restart(h = height.value, chosen = code.value) {
  pad.clear()
  height.value = h
  code.value = lookupDive(h, chosen) ? chosen : '107B'
  const retry = run.state.result?.restart && h === run.state.height && code.value === run.state.code
  run = retry ? restartDive(run) : createRun(h, code.value)
  footage.value = null
  returnToScore = false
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
function press(action, transferred) {
  if (popup.value || paused.value || mode.value === 'replay') return false
  if (turn.value && mode.value === 'ready' && !signal.value) return false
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
  if (action === 'open' && stage.value === 'open') {
    if (transferred) holdingOpen.value = true
    else if (!holdingOpen.value && run.state.phase === 'flight') sendInput('open')
    else return false
    return true
  }
  if (action === stage.value && ['pike', 'tuck', 'twist'].includes(action)) {
    sendInput(action)
    return true
  }
  return false
}
function release(action) {
  if (action === 'drive') steer('centre')
  if (mode.value !== 'live' || paused.value) return
  if (action === 'twist') {
    // Record ordinary commands so score verification and replays reproduce
    // the same arm sweep. Physics delays the grip until the arms clear.
    holdingOpen.value = false
    sendInput('square')
    sendInput('pike')
  } else if (action !== 'open' || holdingOpen.value) {
    holdingOpen.value = false
    sendInput(action === 'drive' ? 'driveUp' : 'open')
  }
}
let originX = 0
function steer(direction) {
  const s = run.state
  if (!s.armstand || mode.value !== 'live' || paused.value || s.phase !== 'approach') return
  const value = direction === 'left' ? 1 : direction === 'right' ? -1 : 0
  if (s.steer !== value) sendInput(direction)
}
function down(id, action) {
  advanceLive(performance.now())
  return pad.down(id, action, action === nextPad.value ? stage.value : null)
}
function up(id, slideTo) {
  advanceLive(performance.now())
  pad.up(id, slideTo)
}
function movePointer(e) {
  const id = e.pointerId
  const action = pad.action(id)
  if (!action || !e.currentTarget.hasPointerCapture(id)) return
  // Crossing the gap does nothing. Entering the next pad with the same
  // finger releases the old control and starts the new one on one tick.
  // Drive can still be physically down just after the feet leave the board.
  const next = steps.value[steps.value.indexOf(action) + 1]
  if (next && !prepared.value && (next === nextPad.value || next === stage.value)) {
    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('.pad')
    if (target?.dataset.action === next) {
      up(id, next)
      return
    }
  }
  if (action !== 'drive' || !frame.value.armstand) return
  const dx = e.clientX - originX
  advanceLive(performance.now())
  steer(Math.abs(dx) < 16 ? 'centre' : dx > 0 ? 'right' : 'left')
}
function pointer(event, action) {
  if (event.button !== 0 || !down(event.pointerId, action)) return
  // Capture on the row so disabling a completed pad cannot cancel a drag.
  event.currentTarget.parentElement.setPointerCapture(event.pointerId)
  if (action === 'drive') originX = event.clientX
}
function interrupt() {
  if (!active.value || paused.value) return
  steer('centre')
  paused.value = true
  // A cancelled touch or focus change discards the physical press. Re-arm
  // the same pad on resume so time cannot run on with a stuck button.
  if (
    mode.value === 'live' &&
    stage.value !== 'entry' &&
    stage.value !== 'open' &&
    (stage.value === 'drive' || frame.value.pressed || frame.value.twisting)
  )
    waiting.value = true
  holdingOpen.value = false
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
  if (unavailable.value || popup.value || e.altKey || e.ctrlKey || e.metaKey) return
  if (e.target.closest('select,input,textarea')) return
  if (e.code === 'Space' && e.target.closest('button:not(.pad)')) return
  if (mode.value === 'replay' && ['ArrowLeft', 'ArrowRight'].includes(e.code)) {
    e.preventDefault()
    scrub(replayTick.value + (e.code === 'ArrowLeft' ? -1 : 1))
    return
  }
  if (frame.value.armstand && ['ArrowLeft', 'ArrowRight'].includes(e.code) && mode.value === 'live') {
    e.preventDefault()
    advanceLive(performance.now())
    steer(e.code === 'ArrowLeft' ? 'left' : 'right')
    return
  }
  const action = shortcuts[e.code]
  if (!action && !['Space', 'KeyR', 'Escape'].includes(e.code)) return
  if (e.key === 'Shift' && stage.value !== 'twist' && nextPad.value !== 'twist') return
  e.preventDefault()
  if (e.repeat) return
  if (props.arcade && mode.value === 'review' && e.code === 'Space') return emit('next')
  if (turn.value && mode.value !== 'replay' && (e.code === 'KeyR' || mode.value === 'review')) return
  if (e.code === 'KeyR') {
    if (turn.value) return
    restart()
    return
  }
  if (e.code === 'Escape') {
    togglePause()
    return
  }
  if (paused.value) {
    if (e.code === 'Space') {
      if (mode.value === 'replay' && replayTick.value >= footage.value.state.tick) replay()
      else resume()
    }
    return
  }
  if (mode.value === 'review' && e.code === 'Space') {
    restart()
    return
  }
  if (mode.value === 'replay') {
    if (e.code === 'Space') togglePause()
    return
  }
  if (dive.value.halfTwists && (action === 'shape' || action === 'pike')) down(e.code, 'open')
  else down(e.code, action === 'shape' ? shape.value : (action ?? stage.value))
}
function keyup(e) {
  up(e.code)
  if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') steer('centre')
}
function hidden() {
  if (document.hidden || unavailable.value) {
    hiddenAt ??= performance.now()
    interrupt()
  } else if (hiddenAt != null) {
    if (turn.value && mode.value === 'ready') signalAt += performance.now() - hiddenAt
    hiddenAt = null
  }
}
function loseView() {
  renderer = null
  unavailable.value = true
  hidden()
  if (dialog.value.open) dialog.value.close()
  nextTick(() => retryView.value?.focus())
}
function restoreView() {
  renderer = createScene(canvas.value, run.log.seed)
  if (!renderer) return loseView()
  unavailable.value = false
  hidden()
  paint()
  if (popup.value) nextTick(() => dialog.value?.showModal())
}
watch(prefersReducedMotion, (reduce) => {
  if (reduce) {
    closeUp.value = false
    orbit.value = false
    paint()
  }
})
// Input can arrive between paints. Advance the same fixed-step clock before
// changing a hold and ignore any older animation timestamp that follows it.
function advanceLive(now) {
  if (mode.value !== 'live' || paused.value || waiting.value || hiddenAt != null || now <= lastTime) return
  const dt = (now - lastTime) / 1000
  lastTime = now
  if (dt > 0.35) return interrupt()
  advancePractice(run, dt, turn.value ? 1 : speed.value)
  const s = run.state
  frame.value = { ...s }
  if (s.phase === 'done' || s.stopped) finish()
}
function loop(now) {
  if (turn.value && mode.value === 'ready' && hiddenAt == null) {
    const elapsed = now - signalAt
    signal.value = elapsed >= 0
    if (elapsed >= warningAfter) seconds.value = Math.ceil((warningAfter + 60000 - elapsed) / 1000)
    if (checkDelay(run, elapsed)) finish()
  }
  if (active.value && !paused.value && !waiting.value && hiddenAt == null) {
    const dt = Math.max(0, (now - lastTime) / 1000)
    if (dt <= 0.35) renderer.trackFrame(dt)
    if (mode.value === 'live') advanceLive(now)
    else if (dt > 0.35) interrupt()
    else {
      lastTime = now
      replayTick.value = Math.min(footage.value.state.tick, replayTick.value + dt * HZ * speed.value)
      frame.value = replayAt(footage.value, replayTick.value)
      if (replayTick.value >= footage.value.state.tick) paused.value = true
    }
    paint()
  } else if (mode.value === 'ready' && !popup.value && !prefersReducedMotion.value && now - lastTime > 40) {
    lastTime = now
    paint()
  }
  anim = requestAnimationFrame(loop)
}
function toggleOrbit() {
  orbit.value = !orbit.value
  paint()
}
function toggleZoom() {
  closeUp.value = !closeUp.value
  paint()
}
function watchDive() {
  if (mode.value !== 'ready' || run.state.attempt === 2) return
  demo.value = true
  run = demonstration(height.value, code.value)
  replay()
}
function replay() {
  if (mode.value !== 'replay') footage.value = run
  mode.value = 'replay'
  replayTick.value = 0
  frame.value = footage.value.frames[0]
  resume()
}
function seekDrive() {
  const { launchTick, plan } = footage.value.state
  scrub(launchTick - plan.throwTicks - 2)
}
function scrub(tick) {
  paused.value = true
  replayTick.value = Math.max(0, Math.min(footage.value.state.tick, Math.round(tick)))
  frame.value = replayAt(footage.value, replayTick.value)
  paint()
}
function inspect(finding) {
  const first = finding.action === 'deduct' && run.previous
  footage.value = first || run
  mode.value = 'replay'
  scrub(first ? first.state.tick : finding.tick)
}
function closeReplay() {
  if (demo.value && !returnToScore) return restart()
  showScore()
}
function showScore() {
  returnToScore = true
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
function saveList(h, codes) {
  hide()
  restart(h, codes.includes(code.value) ? code.value : codes[0])
}
function selectDive(h, chosen) {
  hide()
  restart(h, chosen)
}
function choose(e) {
  restart(height.value, e.target.value)
  e.target.blur()
}
onMounted(() => {
  if (props.arcade) takeTurn()
  restoreView()
  observer = new ResizeObserver(() => {
    renderer?.resize()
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
  <main class="diving-game" :class="{ cabinet: arcade }" :inert="unavailable" @click.capture="pointerFocus">
    <header class="game-nav">
      <button class="game-logo" :aria-label="$msg('Menu')" data-testid="game-menu" @click="emit('menu')">
        <LogoMark :size="32" /><span>{{ $msg('Menu') }}</span>
      </button>
      <div v-if="turn" class="event-nav">
        <b>{{ turn.id ? meet.field[turn.id].name : $msg('You') }} · {{ height }} m</b>
        <span
          >{{ stageTitle }} · {{ $msg('Round {0}/{1}', turn.round, events[meet.event].preset.length) }}</span
        >
      </div>
      <div v-else class="switch heights">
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
      <div v-if="arcade" class="event-nav margin">
        <b>{{ $msg('Total') }}</b>
        <span dir="ltr">{{ (player.total / 100).toFixed(2) }}</span>
      </div>
      <div v-else-if="turn" class="event-nav margin">
        <b
          >{{ $msg('You') }} {{ meet.scores.length ? '#' + player.rank : '—' }} ·
          {{ (player.total / 100).toFixed(2) }}</b
        >
        <span
          >{{ meet.stage === 'final' ? $t('game.podium') : $msg('cut') }}
          <bdi dir="ltr">{{ margin > 0 ? '+' : '' }}{{ (margin / 100).toFixed(2) }}</bdi></span
        >
      </div>
      <div v-else class="utilities">
        <button
          data-testid="competition"
          class="cup-entry"
          :disabled="active"
          :aria-label="$msg('Competition')"
          v-tip:bottom.fixed="$msg('Competition')"
          @click="show('cup')"
        >
          <Trophy /><span>{{ $t('game.compete') }}</span>
        </button>
        <button :aria-label="$msg('Dive lists')" @click="show('lists')">
          <ListOrdered /><span>{{ $msg('Dive lists') }}</span>
        </button>
        <button :aria-label="$t('game.help')" v-tip:bottom.fixed="$t('game.help')" @click="show('help')">
          <CircleHelp />
        </button>
      </div>
    </header>

    <section class="arena" :aria-label="turn ? $msg('Competition') : $t('game.title')">
      <canvas ref="canvas" :aria-label="diveDescription(dive)" @contextlost="loseView" />
      <div class="overlay">
        <div class="identity">
          <div>
            <label v-if="!turn && (mode === 'ready' || mode === 'review')" class="picker">
              <strong>{{ code }}</strong
              ><ChevronDown :size="20" />
              <select :aria-label="$msg('Dive code')" :value="code" @change="choose">
                <option v-for="row in options" :key="row.code" :value="row.code">
                  {{ row.code }} · {{ diveDescription(row) }} · DD {{ row.dd.toFixed(1) }}
                </option>
              </select>
            </label>
            <strong v-else>{{ code }}</strong>
            <span
              >DD <b data-testid="dd">{{ dive.dd.toFixed(1) }}</b></span
            >
          </div>
          <h1>{{ diveDescription(dive) }}</h1>
        </div>
        <div class="tools">
          <div
            v-if="!turn || mode === 'replay'"
            class="switch speeds"
            role="group"
            :aria-label="$t('game.speed')"
          >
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
            v-if="!turn"
            data-testid="reset"
            :aria-label="$msg('Reset')"
            v-tip:bottom.fixed="$msg('Reset') + ' (R)'"
            @click="restart()"
          >
            <RotateCcw />
          </button>
        </div>
      </div>
      <div v-if="paused && mode === 'live' && !popup" class="pause">
        <button class="action primary" @click="resume"><Play :size="19" />{{ $msg('Resume') }}</button>
      </div>
      <Scorecard
        v-if="mode === 'review'"
        :result="result"
        :dive="dive"
        :best="best[bestKey] || 0"
        :tip="resultHint"
        :demo="demo || !!turn"
        :competition="!!turn"
        @inspect="inspect"
      />
      <div v-if="turn && mode === 'ready' && (!arcade || seconds != null)" class="signal" data-testid="signal" role="status">
        <span v-if="!signal">{{ $msg('Referee') }} …</span>
        <span v-else-if="seconds != null">{{ $t('game.delay') }} · {{ seconds }} s</span>
        <span v-else>{{ $t('game.go') }} · {{ $t('game.drive') }}</span>
      </div>
      <div
        v-else-if="(!turn || arcade) && (mode === 'ready' || mode === 'live')"
        class="coach"
        :class="{ quiet: paused }"
      >
        <div v-if="frame.attempt === 2 && stage === 'drive'" class="instruction">
          {{ $t('game.restart') }} · −2.0
        </div>
        <div v-if="frame.armstand && stage === 'drive'" class="balance">
          <span>{{ $t('game.balance') }}</span>
          <b><i :style="{ left: clamp(0.5 - frame.sway * 1.3) * 100 + '%' }"></i></b>
        </div>
        <div class="instruction" aria-live="polite">
          <span class="step" v-if="index < steps.length">{{ index + 1 }}</span>
          {{ hint }}
        </div>
        <div v-if="index < steps.length && !(standing && stage === 'drive')" class="meter" dir="ltr">
          <div class="fill" :style="{ width: progress * 100 + '%' }"></div>
          <div class="target" :class="{ narrow: index > 0 }" :style="twistZone"></div>
          <i :style="{ left: progress * 100 + '%' }"></i>
        </div>
      </div>
      <div v-else-if="mode === 'replay'" class="replay-status">
        <button class="square" :aria-label="$t('game.zoom')" :aria-pressed="closeUp" @click="toggleZoom">
          <ZoomIn />
        </button>
        <button
          v-if="dive.halfTwists"
          class="square"
          :aria-label="$t('game.angle')"
          :aria-pressed="orbit"
          @click="toggleOrbit"
        >
          <Rotate3D />
        </button>
        {{ (replayTick / HZ).toFixed(2) }} s
        <button
          class="square"
          data-testid="scorecard"
          :aria-label="$msg('Judge scores')"
          v-tip:top="$msg('Judge scores')"
          @click="showScore"
        >
          <ClipboardList />
        </button>
        <button v-if="!footage.state.stopped" class="seek-entry" @click="seekDrive">
          {{ $t('game.drive') }}
        </button>
        <button v-if="!footage.state.stopped" class="seek-entry" @click="scrub(footage.state.contactTick)">
          {{ $t('game.entry') }}
        </button>
        <span v-if="result?.hint">{{ resultHint }}</span>
        <span v-else-if="dive.halfTwists && !footage.state.stopped" class="turns"
          ><Orbit :size="15" /> {{ (frame.twist / (Math.PI * 2)).toFixed(2) }} /
          {{ dive.halfTwists / 2 }}</span
        >
      </div>
    </section>

    <footer class="deck">
      <div
        class="controls"
        v-if="mode === 'ready' || mode === 'live'"
        @pointermove="movePointer"
        @pointerup="up($event.pointerId)"
        @pointercancel="pad.cancel($event.pointerId)"
        @lostpointercapture="pad.cancel($event.pointerId)"
      >
        <button
          v-for="(action, i) in steps"
          :key="action"
          class="pad action"
          :data-testid="action"
          :data-action="action"
          :class="{
            next: nextPad === action,
            prepared: prepared === action,
            primary: stage === action,
            held:
              !waiting &&
              stage === action &&
              ((action === 'drive' && mode === 'live') ||
                (action === 'twist' && frame.twisting) ||
                (action === 'open' && holdingOpen) ||
                (action === shape && frame.pressed)),
          }"
          :disabled="
            paused || (action !== stage && action !== nextPad) || (!!turn && mode === 'ready' && !signal)
          "
          @pointerdown.prevent="pointer($event, action)"
          @contextmenu.prevent
          @keydown.enter.prevent="!$event.repeat && down($event.code, action)"
        >
          <Check v-if="i < index" :size="22" /><component v-else :is="icons[action]" :size="23" />
          <span>{{ labels[action] }}</span
          ><kbd dir="ltr">{{ keys[action] }}</kbd>
        </button>
        <button
          v-if="!turn"
          class="action watch"
          :disabled="mode !== 'ready' || frame.attempt === 2"
          @click="watchDive"
          data-testid="demo"
        >
          <Play :size="21" />{{ $t('game.demo', { code }) }}
        </button>
      </div>
      <div v-else-if="mode === 'review'" class="controls review">
        <button class="action" @click="replay"><Video />{{ $t('game.replay') }}</button>
        <button v-if="!turn && !demo && !frame.stopped" class="action" @click="sameLaunch">
          <Repeat2 />{{ $t('game.again') }}
        </button>
        <button v-if="arcade" class="action primary" data-testid="next-round" @click="emit('next')">
          <ChevronRight />{{ result.restart ? $t('game.restart') : meet.closedAt != null ? $t('game.highScores') : $t('meet_day.next_dive') }}
        </button>
        <button v-else-if="turn" class="action primary" data-testid="to-standings" @click="toStandings">
          <ListOrdered />{{ $msg('Standings') }}
        </button>
        <button v-else class="action primary" @click="restart()">
          <RotateCcw />{{
            result.restart ? $t('game.restart') : demo ? $t('game.play', { code }) : $t('common.retry')
          }}
        </button>
      </div>
      <div v-else class="controls timeline">
        <button
          class="square"
          :aria-label="paused ? $msg('Resume') : $t('game.pause')"
          @click="replayTick >= footage.state.tick ? replay() : togglePause()"
        >
          <Play v-if="paused" /><Pause v-else />
        </button>
        <button class="square" :aria-label="$t('game.replay') + ' −'" @click="scrub(replayTick - 1)">
          <StepBack />
        </button>
        <input
          type="range"
          min="0"
          :max="footage.state.tick"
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
      :aria-label="
        popup === 'cup' ? $msg('Competition') : popup === 'lists' ? $msg('Dive lists') : $t('game.help')
      "
      @cancel.prevent="hide"
    >
      <Competition
        v-if="popup === 'cup'"
        v-model="meet"
        :initial="builder.event[0] + height"
        :saved="builder.saved"
        :no-save="noSave"
        @save="checkpoint"
        @turn="takeTurn"
        @close="hide"
      />
      <ListBuilder
        v-show="popup === 'lists'"
        ref="builder"
        :height="height"
        :current="code"
        @play="selectDive"
        @save="saveList"
        @cancel="hide"
      />
      <div v-if="popup === 'help'" class="help">
        <h2>{{ $t('game.help') }}</h2>
        <p>{{ code }} · {{ diveDescription(dive) }}</p>
        <p>{{ $t(dive.halfTwists ? 'game.autoPike' : 'game.handoverHint') }}</p>
        <div v-if="frame.armstand"><ChevronRight :size="18" />{{ $t('game.balance') }}<kbd>← →</kbd></div>
        <div><ChevronRight :size="18" />{{ driveHint }}<kbd>Space</kbd></div>
        <template v-for="action in steps.slice(1)" :key="action">
          <div v-for="key in action === 'open' ? ['tapOpen'] : ['pikeHint', 'openHint']" :key="key">
            <ChevronRight :size="18" /><span>{{ gameText(key, labels[action]) }}</span
            ><kbd dir="ltr">{{ keys[action] }}</kbd>
          </div>
        </template>
        <button class="btn btn-primary" @click="hide">{{ $t('common.close') }}</button>
      </div>
    </dialog>
  </main>
  <section v-if="unavailable" class="view-recovery" role="alert">
    <div class="card">
      <h2>{{ $t('game.title') }}</h2>
      <p>{{ $t('game.viewLost') }}</p>
      <button ref="retryView" class="btn btn-primary" @click="restoreView">{{ $t('common.retry') }}</button>
      <RouterLink to="/" class="btn btn-ghost">DivingHQ</RouterLink>
    </div>
  </section>
</template>

<style scoped src="./practice.css"></style>
