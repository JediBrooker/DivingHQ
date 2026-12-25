const { test } = require('node:test')
const assert = require('node:assert/strict')
let start, step, openingMeter
test.before(async () => ({ start, step, openingMeter } = await import('../src/game/physics.js')))

function attempt(height, at = 1, drive = 1) {
  const s = start(height)
  const states = []
  let opened = false
  while (s.phase !== 'done' && s.tick < 800) {
    const actions = []
    if (s.tick === Math.round(drive * s.idealDrive)) actions.push('driveUp')
    if (s.tick === s.launchTick - 8) actions.push('pike')
    if (s.phase === 'flight' && !opened && openingMeter(s) >= at) {
      actions.push('open')
      opened = true
    }
    step(s, actions)
    states.push({ ...s })
  }
  return { s, states }
}

test('Board bends under the landing and rings after release, platform stays still', () => {
  const board = attempt(3).states
  assert.ok(board.some((s) => s.phase === 'approach' && s.board < -0.25))
  assert.ok(board.some((s) => s.phase === 'flight' && s.board > 0.025))
  assert.ok(attempt(10).states.every((s) => s.board === 0))
})

for (const height of [3, 10]) {
  test(height + ' m drive and opening timing control the outcome', () => {
    const { s, states } = attempt(height)
    assert.equal(s.phase, 'done')
    assert.ok(Math.abs(s.result.error) < 10, JSON.stringify(s.result))
    assert.ok(s.result.points > 65)
    assert.ok(attempt(height, 0.8).s.result.error < -25)
    assert.ok(attempt(height, 1.08).s.result.error > 25)
    assert.equal(s.reach, 1)
    assert.ok(attempt(height, 1, 0.4).s.vy < s.vy)
    const early = attempt(height, 0.7).states
    const frame = states.find((f) => f.openTick === f.tick - 1)
    assert.equal(frame.y, early[frame.tick - 1].y)
    assert.equal(frame.x, early[frame.tick - 1].x)
    assert.ok(frame.angle > early[frame.tick - 1].angle)
    assert.ok(frame.fold > 0.9)
  })
}
test('A missed pike never receives a successful 107B or hangs on entry', () => {
  const s = start(3)
  for (let i = 0; i < 800; i++) step(s, [])
  assert.equal(s.phase, 'done')
  assert.equal(s.result.points, 0)
})

test('The held pike keeps straight knees, pointed feet, and hands under the calves', async () => {
  const { flightPose } = await import('../src/game/pose.js')
  for (const height of [3, 10]) {
    const { states } = attempt(height)
    const pike = states.find((s) => s.fold === 1)
    const { knee, ankle, toes, wrist, fingers } = flightPose(pike)
    const angle = ([x, y]) => Math.atan2(y, x)
    assert.ok(Math.abs(angle(knee) - angle(ankle)) < 1e-6)
    assert.ok(Math.abs(angle(ankle) - angle(toes)) < 0.025)
    assert.ok(wrist[0] > knee[0] && wrist[0] < ankle[0])
    assert.ok(wrist[1] > knee[1])
    assert.ok(Math.abs(angle(fingers) - angle(ankle)) < 0.05)
  }
})

test('First contact uses the drawn hands, including on a slightly angled entry', async () => {
  const { waterContact } = await import('../src/game/pose.js')
  for (const height of [3, 10]) {
    const { s, states } = attempt(height)
    const contact = states.find((f) => f.tick === s.contactTick)
    const before = states.find((f) => f.tick === s.contactTick - 1)
    assert.ok(waterContact(before).depth < 0)
    assert.ok(waterContact(contact).depth >= 0)
    assert.ok(['palm', 'fingers'].includes(waterContact(contact).part))
    assert.equal(s.contactX, waterContact(contact).x)
  }
})

test('The toes leave the tip without sinking through the rebounding board', async () => {
  const { waterContact } = await import('../src/game/pose.js')
  for (const height of [3, 10]) {
    for (const drive of [1, 0.4]) {
      const { states } = attempt(height, 1, drive)
      const flight = states.filter((s) => s.phase === 'flight').slice(0, 10)
      const belowTip = (s) => waterContact({ ...s, y: s.y - s.height - s.board }).depth
      assert.ok(Math.abs(belowTip(flight[0])) < 0.001)
      assert.ok(flight.slice(1).every((s) => belowTip(s) < 0))
    }
  }
})

test('The set and pike lead to an arm sweep and extension on release', async () => {
  const { flightPose } = await import('../src/game/pose.js')
  for (const height of [3, 10]) {
    const { states, s } = attempt(height)
    const set = states[s.launchTick - 1]
    assert.ok(set.angle > 0.35 && set.fold > 0 && set.fold < 0.6)
    assert.ok(states[s.launchTick + 10].fold > 0.4)
    assert.ok(set.x > 0)
    const compact = states.find((f) => f.fold === 1)
    const open = states.find((f) => f.openTick !== null && f.fold < 0.7)
    assert.ok(open.reach < 0.75)
    const entry = states[s.contactTick - 1]
    const pose = flightPose(entry)
    assert.ok(pose.inertia > flightPose(compact).inertia * 2.5)
    assert.ok(entry.fold < 0.27)
    assert.equal(entry.reach, 1)
    assert.ok(pose.fingers[1] < pose.head[1] - 0.38)
    // The arms are locked in line with the torso while the legs finish.
    for (const [x, y] of [pose.elbow, pose.wrist]) {
      const [sx, sy] = pose.shoulder
      assert.ok(Math.abs(sx * y - sy * x) < 0.001)
      assert.ok(sx * x + sy * y > sx * sx + sy * sy)
    }
    const held = attempt(height, Infinity).s
    assert.equal(held.openTick, null)
    assert.equal(held.fold, 1)
    assert.equal(held.reach, 0)
  }
})

test('Moving the arms produces counter-rotation with zero external torque', async () => {
  const { flightPose, rotationStep } = await import('../src/game/pose.js')
  const before = flightPose({ fold: 0, reach: 0.5, armSet: 0, grip: 0 })
  const after = flightPose({ fold: 0, reach: 0.525, armSet: 0, grip: 0 })
  assert.ok(rotationStep(before, after, 0) > 0)
  assert.ok(Math.abs(rotationStep(before, after, 0) + rotationStep(after, before, 0)) < 1e-8)
})

test('The hurdle finishes on both feet, toes stay planted through the press, and the launch joints match', async () => {
  const { approachPose } = await import('../src/game/takeoff.js')
  const { footwork } = await import('../src/game/physics.js')
  const { hip, link, flightPose } = await import('../src/game/pose.js')
  for (const height of [3, 10]) {
    const { states, s } = attempt(height)
    const last = states.slice(s.launchTick - footwork(height).contact - 1, s.launchTick)
    for (const f of last) {
      const { x, y, legs } = approachPose(f, 3)
      assert.deepEqual(legs[0], legs[1])
      const [thigh, bend, foot] = legs[0]
      const toes = link(link(link(hip, thigh, 0.445), thigh + bend, 0.427), foot, 0.142)
      assert.ok(Math.abs(x + toes[0]) < 1e-5)
      assert.ok(Math.abs(y + toes[1] + f.board) < 0.055)
    }
    const launch = last.at(-1)
    const pose = flightPose(launch)
    const fromBoard = approachPose(launch, 3)
    assert.ok(Math.abs(fromBoard.lean - pose.lean - launch.angle) < 1e-6)
    assert.ok(Math.abs(fromBoard.legs[0][0] - pose.legAngle + launch.angle) < 1e-6)
    assert.ok(Math.abs(Math.sin(fromBoard.arms[0]) - Math.sin(pose.handAngle - launch.angle)) < 1e-6)
    const [cx, cy] = pose.centre
    assert.ok(
      Math.abs(fromBoard.x + cx * Math.cos(launch.angle) - cy * Math.sin(launch.angle) - launch.x) < 1e-5,
    )
    assert.ok(
      Math.abs(fromBoard.y + cx * Math.sin(launch.angle) + cy * Math.cos(launch.angle) - height + launch.y) <
        1e-5,
    )
  }
})

test('3 m reference sequence has a high hurdle, feet together, arm drive at maximum bend, and a late opening', async () => {
  const { approachPose } = await import('../src/game/takeoff.js')
  const { demonstration } = await import('../src/game/replay.js')
  const { frames, state } = demonstration(3)
  const before = (ticks) => approachPose(frames[state.launchTick - ticks], 3.35)
  const knee = before(151)
  assert.ok(knee.legs[1][0] > 1.3 && knee.legs[0][0] < 0.1)
  const top = before(110)
  assert.ok(top.legs[0].every((angle, i) => Math.abs(angle - top.legs[1][i]) < 1e-6))
  assert.ok(Math.abs(top.arms[0] - Math.PI) < 0.2)
  const load = frames.reduce((lowest, f) => (f.board < lowest.board ? f : lowest))
  assert.equal(load.tick, state.idealDrive)
  assert.ok(before(22).arms[0] > 2 * Math.PI)
  const flight = (state.contactTick - state.launchTick) / 120
  const opening = (state.contactTick - state.openTick) / 120
  assert.ok(flight > 1.35 && flight < 1.5)
  assert.ok(opening > 0.26 && opening < 0.37)
  assert.ok(frames.some((f) => f.reach === 1 && f.fold > 0.08))
})

test('Holding the next pad as Twist ends uses the same arm transition as the demonstration', async () => {
  const { catalogue } = await import('../src/game/catalogue.js')
  const { createRun, command, advance, demonstration } = await import('../src/game/replay.js')
  for (const { height, code, halfTwists } of catalogue) {
    if (!halfTwists) continue
    const reference = demonstration(height, code)
    const run = createRun(height, code)
    for (const { tick, action } of reference.log.inputs) {
      const when = action === 'pike' ? reference.state.squareTick : tick
      advance(run, (when - run.state.tick) / 120)
      command(run, action)
    }
    advance(run, 3)
    assert.equal(run.state.result.error, reference.state.result.error, code)
    assert.equal(run.state.result.points, reference.state.result.points, code)
  }
})

test('After the feet clear, a forward or inward roll changes the direction of travel and the hips reopen', async () => {
  const { demonstration } = await import('../src/game/replay.js')
  for (const [height, code, sign] of [
    [3, '107B', -1],
    [10, '109C', -1],
    [3, '5152B', -1],
    [3, '405B', 1],
    [10, '407C', 1],
  ]) {
    const { state, frames } = demonstration(height, code)
    const full = frames[state.submergedTick]
    const dx = (state.x - full.x) * sign
    assert.ok(dx > 0.35 && dx < 1.25, code + ' travels along the underwater turn')
    const underwater = frames.slice(state.submergedTick)
    assert.ok(Math.max(...underwater.map((f) => f.fold)) > 0.55, code)
    assert.ok(state.fold < 0.18 && state.y < -1.3, code + ' extends into the glide')
    assert.ok(state.angle > full.angle, code + ' retains the direction of rotation')
    for (let i = 1; i < underwater.length; i++) {
      const a = underwater[i - 1],
        b = underwater[i]
      assert.ok(Math.hypot(b.x - a.x, b.y - a.y) <= a.sinkSpeed / 120 + 0.001)
      assert.ok(b.sinkSpeed <= a.sinkSpeed)
    }
  }
})
