import { review } from './referee.js'
import { gripAfterTwist, twistMeter } from './rotation.js'
import { start, step, input, HZ, openingMeter, smooth } from './physics.js'

export const replayVersion = 14

export function createRun(height, code = '107B') {
  const state = start(height, code)
  return {
    state,
    frames: [{ ...state }],
    remainder: 0,
    log: { version: replayVersion, attempt: 1, catalogue: 1, seed: 109, rules: '2026-02', code, height, inputs: [] },
  }
}

export function command(run, action) {
  if (run.state.stopped || run.state.contactTick !== null) return
  // Change the control state immediately, preserving order even when two
  // actions arrive on the same tick. Motion still advances at fixed steps.
  input(run.state, action)
  run.log.inputs.push({ tick: run.state.tick, action })
}

// Seconds of simulation time, independent of display refresh or playback speed.
export function advance(run, seconds, officiated = false) {
  run.remainder += seconds * HZ
  while (run.remainder >= 1 - 1e-9 && run.state.phase !== 'done' && !run.state.stopped) {
    const s = run.state
    step(s)
    // Uninterrupted motion studies can still inspect an attempted
    // recovery. In playable practice a referee stops the armstand.
    if (officiated && s.phase === 'approach' && (s.feetDownTick != null || s.movedHandTick != null)) {
      const decision = review(s.dive, s, s.attempt)
      s.stopped = true
      s.result = {
        ...decision,
        slots: [],
        points: decision.failed ? 0 : null,
        points100: decision.failed ? 0 : null,
      }
    }
    run.frames.push({ ...run.state })
    run.remainder -= 1
  }
}

// Normal approaches slow at toe-off. On a standing dive, ease into the
// practice speed during the final descent so the player can see the legs
// change direction. Time spent on each tick is independent of frame rate.
export function advancePractice(run, seconds, speed) {
  if (speed === 1) return advance(run, seconds, true)
  const s = run.state
  const dip = s.plan.dipTick
  const slowAt = dip == null ? s.launchTick : dip - 30
  const now = s.tick + run.remainder
  const approach = Math.min(seconds, Math.max(0, (slowAt - now) / HZ))
  let steps = approach * HZ
  let remaining = seconds - approach
  if (dip != null) {
    // Ramp for 16 ticks, then keep the chosen speed through the push.
    const start = Math.max(slowAt, Math.floor(now))
    for (let tick = start; remaining > 0 && tick < slowAt + 16; tick++) {
      const rate = HZ * (1 - (1 - speed) * smooth((tick - slowAt) / 16))
      const portion = Math.min(remaining, (tick + 1 - Math.max(tick, now)) / rate)
      steps += portion * rate
      remaining -= portion
    }
  }
  const recovery = s.contactTick === null ? 0 : smooth(((s.tick - s.contactTick) / HZ - 0.3) / 0.2)
  advance(run, steps / HZ + remaining * (speed + (1 - speed) * recovery), true)
}

export function restartDive(previous) {
  if (!previous.state.result?.restart) throw new RangeError('No restart awarded')
  const run = createRun(previous.state.height, previous.state.code)
  run.state.attempt = run.log.attempt = 2
  run.frames[0] = { ...run.state }
  run.previous = previous
  return run
}

export function replayAt(run, tick) {
  return run.frames[Math.max(0, Math.min(run.frames.length - 1, Math.round(tick)))]
}

// Preserve the approach and the launch impulse. The player takes control at
// board release, even if the original attempt never reached a pike.
export function retryFlight(previous) {
  const run = createRun(previous.state.height, previous.state.code)
  run.log.attempt = previous.log.attempt
  run.previous = previous.previous
  const tick = previous.state.launchTick
  run.frames = previous.frames.slice(0, tick + 1)
  run.log.inputs = previous.log.inputs.filter(
    (i) => i.tick < tick && ['driveUp', 'left', 'right', 'centre'].includes(i.action),
  )
  run.state = {
    ...run.frames[tick],
    pikeTick: null,
    pressed: false,
    twisting: false,
    twistTick: null,
    squareTick: null,
    twistAssist: null,
  }
  run.frames[tick] = { ...run.state }
  return run
}

// Both the player and the demonstration release using the same projected
// cue. Only the demonstration can look one tick ahead to pick the nearer one.
function holdUntil(run, meter) {
  const s = run.state
  let ratio = meter(s)
  while (s.phase === 'flight' && ratio < 1) {
    const next = { ...s }
    step(next)
    const predicted = meter(next)
    if (predicted >= 1 && predicted - 1 >= 1 - ratio) break
    ratio = predicted
    advance(run, 1 / HZ)
  }
}

export function demonstration(height, code = '107B') {
  const run = createRun(height, code)
  const s = run.state
  advance(run, s.idealDrive / HZ)
  command(run, 'driveUp')
  const shape = s.dive.position === 'C' ? 'tuck' : 'pike'
  command(run, s.twistTarget ? 'twist' : shape)
  advance(run, (s.launchTick - s.tick) / HZ)
  if (s.twistTarget) {
    holdUntil(run, (f) => twistMeter(f, HZ))
    command(run, 'square')
    advance(run, gripAfterTwist / HZ)
    command(run, shape)
  }
  holdUntil(run, openingMeter)
  command(run, 'open')
  advance(run, 4)
  return run
}
