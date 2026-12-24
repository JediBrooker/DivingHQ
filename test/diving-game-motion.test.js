const { before, test } = require('node:test')
const assert = require('node:assert/strict')

let demonstration, flightPose, approachPose, HZ
before(async () => {
  ;({ demonstration } = await import('../src/game/replay.js'))
  ;({ flightPose } = await import('../src/game/pose.js'))
  ;({ approachPose } = await import('../src/game/takeoff.js'))
  ;({ HZ } = await import('../src/game/physics.js'))
})

// Approximate windows in the side views, relative to last toe contact.
// A broadcast image can be several simulation ticks either side of the event.
test('The platform knee lift and overhead arms precede the two-foot catch by about 0.4 s', () => {
  const { state, frames } = demonstration(10)
  const before = (seconds) => approachPose(frames[state.launchTick - Math.round(seconds * HZ)], 3.35)
  const knee = before(0.59)
  assert.ok(knee.legs[1][0] > 1.28)
  assert.ok(knee.arms.every((a) => Math.cos(a) < -0.9))
  const plant = before(0.2)
  assert.deepEqual(plant.legs[0], plant.legs[1])
  assert.ok(plant.y > -1 && plant.x < 0)
})

test('The springboard throw leads the platform throw, with the hands already below the shoulders at release', () => {
  const release = (h) => {
    const { state, frames } = demonstration(h)
    const s = frames[state.launchTick]
    const p = flightPose(s)
    return { lean: p.lean + s.angle, arm: p.handAngle - s.angle }
  }
  const board = release(3),
    platform = release(10)
  assert.ok(board.lean > 1.54 && board.lean < 1.8)
  assert.ok(Math.abs(board.arm) < 0.35)
  assert.ok(platform.lean > 0.75 && platform.lean < 1.08)
  assert.ok(platform.arm > 1.1 && platform.arm < 1.65)
})

for (const h of [3, 10]) {
  test(h + ' m flight follows the reference timing with gravity acting on the mass centre', () => {
    const { state, frames } = demonstration(h)
    const duration = (state.contactTick - state.launchTick) / HZ
    assert.ok(Math.abs(duration - (h === 3 ? 1.46 : 1.62)) < 0.035, duration)
    const flight = frames.slice(state.launchTick, state.contactTick)
    for (let i = 2; i < flight.length; i++) {
      const acceleration = (flight[i].y - 2 * flight[i - 1].y + flight[i - 2].y) * HZ ** 2
      assert.ok(Math.abs(acceleration + 9.81) < 1e-6)
    }
    const approach = flight.at(-14)
    assert.ok(approach.fold > 0.22 && approach.reach > 0.8, 'legs still opening as arms reach')
    assert.ok(Math.abs(state.result.error) < 5)
  })
  test(
    h + ' m carries impact velocity into a progressive underwater turn without changing the result',
    () => {
      const { state, frames } = demonstration(h)
      const at = state.contactTick
      const speed = (i) => (frames[at + i - 1].y - frames[at + i].y) * HZ
      assert.ok(Math.abs(speed(1) - speed(0)) < 0.5, 'no speed reset at the waterline')
      assert.ok(speed(1) > speed(14) && speed(14) > speed(42) && speed(42) > 0)
      const entry = frames[at]
      assert.ok(frames[at + 3].angle > entry.angle, 'retain rotation')
      const legError = (f) => Math.abs(f.angle - flightPose(f).legAngle - 7 * Math.PI)
      assert.ok(legError(entry) > 0.3 && legError(entry) < 0.72, 'legs trail the vertical hands')
      assert.ok(Math.abs(entry.angle + flightPose(entry).lean - 7 * Math.PI) < 0.1, 'arms in line at contact')
      const straight = frames[at + (h === 3 ? 12 : 8)]
      assert.ok(legError(straight) < 0.14 && straight.fold < 0.04, 'finish the line before the hips enter')
      const feet = frames.slice(at).find((f) => f.immersion === 1)
      const shape = flightPose(feet)
      const dx = shape.toes[0] - shape.centre[0],
        dy = shape.toes[1] - shape.centre[1]
      const toeX = feet.x + dx * Math.cos(feet.angle) - dy * Math.sin(feet.angle)
      assert.ok(Math.abs(toeX - entry.contactX) < 0.32, 'feet follow the hands through a narrow opening')
      const immersed = frames[at + 42]
      assert.ok(immersed.y < -1 && immersed.fold > 0.35, 'roll under the surface')
      assert.ok(immersed.angle > entry.angle + 0.55)
      assert.deepEqual(state.result, entry.result)
    },
  )
}

test('A clean entry produces a smaller surface disturbance than a broadside impact', async () => {
  const { start, step } = await import('../src/game/physics.js')
  for (const h of [3, 10]) {
    const run = demonstration(h)
    const clean = run.frames[run.state.contactTick]
    const miss = start(h)
    while (miss.contactTick === null && miss.tick < 800) step(miss)
    assert.ok(miss.splash > 3 * clean.splash && clean.splash > 0)
  }
})
