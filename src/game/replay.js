import { review } from './referee.js'
import { gripAfterTwist, twistMeter } from './rotation.js'
import { start, step, input, HZ, openingMeter, smooth } from './physics.js'

export function createRun(height, code = '107B') {
  const state = start(height, code)
  return {
    state,
    frames: [{ ...state }],
    remainder: 0,
    log: { version: 12, attempt: 1, catalogue: 1, seed: 109, rules: '2026-02', code, height, inputs: [] },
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

// The approach is at normal speed. Keep the selected flight speed through
// the entry, then ease back to normal as the bubbles clear.
export function advancePractice(run, seconds, speed) {
  const s = run.state
  const approach = Math.min(seconds, Math.max(0, (s.launchTick - s.tick - run.remainder) / HZ))
  const recovery = s.contactTick === null ? 0 : smooth(((s.tick - s.contactTick) / HZ - 0.3) / 0.2)
  advance(run, approach + (seconds - approach) * (speed + (1 - speed) * recovery), true)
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
