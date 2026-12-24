import { start, step, input, HZ, openingMeter, smooth } from './physics.js'

export function createRun(height) {
  const state = start(height)
  return {
    state,
    frames: [{ ...state }],
    remainder: 0,
    log: { version: 4, catalogue: 1, seed: 109, rules: '2026-02', code: '107B', height, inputs: [] },
  }
}

export function command(run, action) {
  if (run.state.contactTick !== null) return
  // Change the control state immediately, preserving order even when two
  // actions arrive on the same tick. Motion still advances at fixed steps.
  input(run.state, action)
  run.log.inputs.push({ tick: run.state.tick, action })
}

// Seconds of simulation time, independent of display refresh or playback speed.
export function advance(run, seconds) {
  run.remainder += seconds * HZ
  while (run.remainder >= 1 - 1e-9 && run.state.phase !== 'done') {
    step(run.state)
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
  advance(run, approach + (seconds - approach) * (speed + (1 - speed) * recovery))
}

export function replayAt(run, tick) {
  return run.frames[Math.max(0, Math.min(run.frames.length - 1, Math.round(tick)))]
}

// Preserve the approach and the launch impulse. The player takes control at
// board release, even if the original attempt never reached a pike.
export function retryFlight(previous) {
  const run = createRun(previous.state.height)
  const tick = previous.state.launchTick
  run.frames = previous.frames.slice(0, tick + 1)
  run.log.inputs = previous.log.inputs.filter((i) => i.tick < tick && i.action === 'driveUp')
  run.state = { ...run.frames[tick], pikeTick: null, pressed: false }
  run.frames[tick] = { ...run.state }
  return run
}

// An example played with the same controls and physical constraints as a
// user attempt. Pick the closer of two adjacent release ticks.
export function demonstration(height) {
  const run = createRun(height)
  const s = run.state
  advance(run, s.idealDrive / HZ)
  command(run, 'driveUp')
  command(run, 'pike')
  advance(run, (s.launchTick - s.tick) / HZ)
  let ratio = openingMeter(s)
  while (s.openTick === null && ratio < 1) {
    const next = { ...s }
    step(next)
    const predicted = openingMeter(next)
    if (predicted >= 1 && predicted - 1 >= 1 - ratio) break
    ratio = predicted
    advance(run, 1 / HZ)
  }
  command(run, 'open')
  advance(run, 4)
  return run
}
