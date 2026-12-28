const { test, before } = require('node:test')
const assert = require('node:assert/strict')
let approachPose, link, start, step, footwork, HZ
before(async () => {
  ;({ approachPose } = await import('../src/game/takeoff.js'))
  ;({ link } = await import('../src/game/pose.js'))
  ;({ start, step, footwork, HZ } = await import('../src/game/physics.js'))
})
function approach(height, span = 2.56) {
  const state = start(height)
  const frames = []
  while (state.tick < state.launchTick) {
    const pose = approachPose(state, 3.35, span)
    const feet = pose.legs.map(([a, b, foot]) => {
      const knee = link([pose.x, pose.y], a, 0.445)
      const ankle = link(knee, a + b, 0.427)
      const [x, y] = link(ankle, foot, 0.142)
      return { ankle, knee, tip: [x - 0.05 * Math.cos(foot), y + 0.05 * Math.sin(foot)], foot }
    })
    frames.push({ ...pose, feet, board: state.board })
    step(state)
  }
  return frames
}

test('The ready stance stacks each knee above a planted ankle before the first step', () => {
  for (const height of [3, 10]) {
    const [ready] = approach(height)
    for (const { ankle, knee, tip } of ready.feet) {
      assert.ok(Math.abs(knee[0] - ankle[0]) < 0.02)
      assert.ok(Math.abs(ankle[1] + 0.05) < 0.001)
      assert.ok(Math.abs(tip[1]) < 0.001)
    }
  }
})

test('The first two steps clear the board low, roll through the foot, and transfer weight before toe-off', () => {
  const frames = approach(3)
  for (const [side, plant, next] of [
    [0, 60, 124],
    [1, 124, 154],
  ]) {
    const foot = (t) => frames[t].feet[side]
    assert.ok(foot(plant).foot > Math.PI / 2, 'heel arrives before the toes')
    const x = foot(plant + 12).ankle[0]
    for (let t = plant + 12; t <= next - 24; t++)
      assert.ok(Math.abs(foot(t).ankle[0] - x) < 0.001, 'no foot slide')
    assert.ok(frames[plant].x < x && frames[next].x > x, 'hips travel across the planted ankle')
  }
  for (const [side, from, to] of [
    [0, 6, 60],
    [1, 78, 124],
  ]) {
    const clearances = frames.slice(from, to).map((f) => -f.feet[side].tip[1])
    assert.ok(Math.max(...clearances) < 0.1, 'avoid marching')
    assert.ok(Math.max(...clearances) > 0.02, 'clear the board')
    assert.ok(Math.min(...clearances) > -0.005, 'stay above the surface')
  }
})

test('A small two-foot bounce precedes a single-foot plant and the high knee on springboard only', () => {
  const frames = approach(3)
  const together = frames[215]
  assert.ok(together.board < -0.1)
  assert.deepEqual(together.legs[0], together.legs[1])
  assert.ok(frames[250].arms.every((a) => a < -0.85))
  assert.ok(frames[250].feet.every((f) => f.tip[1] < -0.14))
  const plant = frames[295]
  assert.ok(plant.feet[1].ankle[1] < plant.feet[0].ankle[1] - 0.22)
  assert.ok(frames[footwork(3).walkTicks].arms.every((a) => a > 2.35))
  assert.ok(approach(10).every((f) => f.board === 0))
})

test('10 m builds from steps into running strides with a paired arm swing', () => {
  const frames = approach(10)
  const { walkTicks } = footwork(10)
  const speed = (t) => ((frames[t + 10].x - frames[t].x) * HZ) / 10
  assert.ok(speed(50) < speed(120) && speed(120) < speed(195))
  assert.ok(speed(195) > 2.5)
  const airborne = (f) => f.feet.every(({ tip, ankle }) => tip[1] < -0.01 && ankle[1] < -0.07)
  const run = frames.slice(115, walkTicks)
  const flights = run.filter((f, i) => i && airborne(f) && !airborne(run[i - 1]))
  assert.equal(flights.length, 2, 'two running strides break contact before the skip')
  assert.ok(run.some((f) => f.arms.every((a) => Math.sin(a) < -0.55)))
  assert.ok(run.some((f) => f.arms.every((a) => Math.sin(a) > 0.85) && f.bend > 0.8))
  for (let i = 1; i < run.length; i++) {
    for (const leg of [0, 1]) {
      assert.ok(Math.abs(run[i].legs[leg][1] - run[i - 1].legs[leg][1]) < 0.19, 'knee straightens smoothly')
    }
  }
  const push = frames[walkTicks]
  assert.ok(Math.abs(push.feet[0].tip[1]) < 0.005)
  assert.ok(push.feet[1].knee[1] - push.y < 0.24)
})

test('10 m gathers early in a low skip and keeps the arms high into a short two-foot plant', () => {
  const frames = approach(10)
  const { walkTicks, hurdle, contact, throwTicks } = footwork(10)
  const skip = frames.slice(walkTicks, walkTicks + hurdle)
  assert.ok(skip.at(-1).x - skip[0].x > 0.75)
  const rise = Math.max(...skip.map((f) => skip[0].y - f.y))
  assert.ok(rise > 0.13 && rise < 0.25)
  assert.ok(contact / HZ > 0.18 && contact / HZ < 0.24)
  for (const f of frames.slice(walkTicks + Math.ceil(hurdle / 2), -throwTicks)) {
    assert.deepEqual(f.legs[0], f.legs[1])
    assert.ok(f.arms.every((a) => Math.cos(a) < -0.85) && f.bend < 0.1)
  }
  const plant = frames.slice(-contact)
  assert.ok(plant[0].x < plant[0].feet[0].ankle[0] - 0.08)
  assert.ok(plant[0].y > skip[Math.floor(hurdle / 2)].y)
  assert.ok(plant[0].y < plant[Math.floor(contact / 3)].y)
  assert.ok(plant.at(-1).x > plant[0].x + 0.2)
})

test('Foot speed and hip travel stay continuous through support changes on both apparatuses', () => {
  for (const [height, span] of [
    [3, 2.56],
    [3, 1.93],
    [10, 2.56],
  ]) {
    const frames = approach(height, span).slice(0, footwork(height).walkTicks + 1)
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1],
        b = frames[i]
      assert.ok(b.x >= a.x - 0.001 && b.x - a.x < 0.033, 'hip travel at ' + i)
      assert.ok(Math.abs(b.y - a.y) < 0.05, 'hip height at ' + i)
      for (const side of [0, 1]) {
        const [x, y] = a.feet[side].ankle,
          [xx, yy] = b.feet[side].ankle
        assert.ok(Math.hypot(xx - x, yy - y) < 0.07, 'ankle travel at ' + i)
        assert.ok(Math.abs(a.arms[side] - b.arms[side]) < 0.17, 'arm swing at ' + i)
      }
    }
  }
})

test('The vertical reach leads into a forward throw while the toes are still loaded', async () => {
  const { demonstration } = await import('../src/game/replay.js')
  const { flightPose } = await import('../src/game/pose.js')
  for (const height of [3, 10]) {
    const { state, frames } = demonstration(height)
    const release = state.launchTick
    const upright = release - (height === 3 ? 21 : 15)
    for (const f of frames.slice(upright - 1, upright + 2)) {
      const { arms, bend, lean } = approachPose(f, 3.35)
      assert.ok(lean < 0.24 && Math.abs(bend) < 1e-6)
      assert.ok(arms.every((a) => Math.abs(Math.cos(a) + 1) < 1e-6))
    }
    let last = 0
    for (const f of frames.slice(release - 5, release)) {
      const { x, y, arms, legs, lean } = approachPose(f, 3.35)
      const [thigh, knee, foot] = legs[0]
      const toes = link(link(link([x, y], thigh, 0.445), thigh + knee, 0.427), foot, 0.142)
      assert.ok(Math.abs(toes[0]) < 1e-6 && Math.abs(toes[1] + f.board) < 0.04)
      assert.ok(
        arms.every((a) => Math.sin(a) > 0.05),
        'hands move ahead of the shoulders while supported',
      )
      assert.ok(lean > 0.2)
      assert.ok(f.momentum > last && f.momentum <= state.momentum)
      last = f.momentum
    }
    const released = frames[release]
    assert.ok(released.momentum > 0)
    const pose = flightPose(released)
    const next = frames[release + 1]
    assert.ok(next.armSet < released.armSet)
    const arm = pose.handAngle - released.angle
    assert.ok(height === 3 ? Math.cos(arm) > 0.95 : Math.sin(arm) > 0.95)
    assert.ok(frames.slice(release, state.contactTick).every((f) => f.momentum === released.momentum))
  }
})

test('Back and inward springboard rocks use the ankles before one continuous knee press', async () => {
  const { pivot } = await import('../src/game/physics.js')
  for (const code of ['205B', '207C', '405B', '407B', '407C']) {
    const s = start(3, code)
    const frames = []
    while (s.tick < s.launchTick) {
      const { x, y, legs } = approachPose(s)
      assert.deepEqual(legs[0], legs[1])
      const [thigh, bend, foot] = legs[0]
      const ankle = link(link([0, 0], thigh, 0.445), thigh + bend, 0.427)
      const toe = link(ankle, foot, 0.142)
      assert.ok(Math.abs(x + s.facing * toe[0] - pivot(s)) < 1e-6, code + ' fixed toes')
      frames.push({ board: s.board, knee: -bend, lift: toe[1] - ankle[1], hip: y })
      step(s)
    }
    const crests = []
    for (let i = 1; i < frames.length - 1; i++) {
      if (frames[i].board > frames[i - 1].board && frames[i].board > frames[i + 1].board) crests.push(i)
    }
    assert.equal(crests.length, 2, code)
    const prep = frames.slice(0, crests.at(-1) + 1)
    assert.ok(prep.every((f) => f.knee === 0), code + ' straight knees through both rocks')
    for (const [from, to] of [
      [0, crests[0]],
      [crests[0], crests[1]],
    ]) {
      const rock = frames.slice(from, to + 1)
      const low = rock.reduce((a, b) => (a.board < b.board ? a : b))
      const drop = rock.reduce((a, b) => (a.lift < b.lift ? a : b))
      assert.ok(rock.indexOf(drop) < rock.indexOf(low), code + ' ankle drop leads the board')
      assert.ok(rock[0].lift - drop.lift > 0.025, code + ' visible heel drop')
      assert.ok(low.hip > rock.at(-1).hip, code + ' hips rise on the rebound')
    }
    for (let i = crests.at(-1) + 1; i < frames.length; i++) {
      const change = frames[i].knee - frames[i - 1].knee
      assert.ok(i <= s.plan.dipTick ? change >= 0 : change <= 0, code + ' single press')
    }
  }
})

test('Standing launches reward the final knee bend and the first part of the push on either surface', async () => {
  const { catalogue } = await import('../src/game/catalogue.js')
  const { input } = await import('../src/game/physics.js')
  for (const { height, code } of catalogue) {
    const s = start(height, code)
    if (s.running || s.armstand) continue
    // Read what the player sees, independently of the timing calculation.
    const bends = []
    while (s.tick < s.launchTick) {
      bends.push(-approachPose(s).legs[0][1])
      step(s)
    }
    const dip = bends.indexOf(Math.max(...bends))
    const label = height + ' m ' + code
    function launch(at) {
      const attempt = start(height, code)
      while (attempt.tick < attempt.launchTick) {
        if (attempt.tick === at) input(attempt, 'driveUp')
        step(attempt)
      }
      return attempt
    }
    const best = launch(dip)
    assert.equal(best.quality, 1, label)
    for (const tick of [dip + 2, Math.floor((dip + s.launchTick) / 2)]) {
      const rise = launch(tick)
      assert.ok(bends[tick] < bends[dip])
      assert.equal(rise.vy, best.vy, label)
      assert.equal(rise.momentum, best.momentum, label)
    }
    for (const miss of [launch(dip - 28), launch(s.launchTick - 1), s]) {
      assert.ok(miss.vy < best.vy && Math.abs(miss.momentum) < Math.abs(best.momentum), label)
    }
  }
})
