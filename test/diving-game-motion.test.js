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

// Broadcast references, from last toe contact to first hand contact:
// Wang Zongyuan, 9.25–10.87 s https://www.youtube.com/watch?v=yBdzT0u27G0&t=8s
// Tian Liang, 24.39–26.16 s https://www.youtube.com/watch?v=dLmGLR1Vqpk&t=23s
for (const [height, code, duration, foldStart] of [
  [3, '5337D', 1.62, 1.2],
  [10, '5237D', 1.77, 1.32],
]) {
  test(code + ' stays long through the twist, folds late, and reaches for entry', () => {
    const { state, frames } = demonstration(height, code)
    const { launchTick, contactTick, openTick, pikeTick } = state
    const launch = frames[launchTick]
    const release = flightPose(launch)
    assert.ok(Math.cos(release.handAngle - launch.angle) < -0.9, 'arms overhead')
    assert.ok(Math.abs(release.kneeBend) < 0.25, 'legs nearly extended')
    assert.ok(Math.abs((contactTick - launchTick) / HZ - duration) < 0.05)
    assert.ok(Math.abs((pikeTick - launchTick) / HZ - foldStart) < 0.06)
    for (const frame of frames.slice(launchTick + Math.round(0.2 * HZ), pikeTick)) {
      assert.ok(Math.abs(frame.fold) < 0.05)
    }
    const fold = flightPose(frames[openTick])
    assert.ok(Math.abs(frames[openTick].twist - 7 * Math.PI) < 0.05)
    assert.ok(fold.lean + fold.legAngle > 2 && Math.abs(fold.kneeBend) < 0.05)
    const [x, y] = fold.fingers
    assert.ok(Math.hypot(x - fold.ankle[0], y - fold.ankle[1]) < 0.08, 'reach towards the ankles')
    assert.ok(frames[contactTick].reach > 0.95 && Math.abs(state.result.error) < 5)
  })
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

// Input recordings, in 120 Hz ticks. Release Drive and hold the next pad,
// optionally release Twist and grip the legs, then release the shape pad.
// The earlier arm extension on back and reverse entries shifts the
// recorded opening by one or two ticks at unchanged take-off momentum.
// Keep these independent of the live meters so a drift in timing is visible.
const recordings = {
  3: {
    '107B': [480, 635],
    '109C': [480, 641],
    '205B': [239, 383],
    '207C': [239, 391],
    '305B': [480, 633],
    '307C': [480, 635],
    '405B': [227, 383],
    '407B': [227, 387],
    '407C': [227, 385],
    '5152B': [480, 610, 618, 645],
    '5154B': [480, 622, 630, 657],
    '5156B': [480, 631, 639, 661],
    '5337D': [480, 636, 644, 669],
    '5353B': [480, 578, 586, 638],
  },
  10: {
    '107B': [273, 439],
    '109C': [273, 438],
    '207B': [220, 383],
    '207C': [220, 370],
    '305C': [208, 354],
    '307C': [208, 372],
    '407C': [224, 359],
    '5237D': [220, 379, 387, 416],
    '5253B': [220, 310, 318, 383],
    '5255B': [220, 336, 344, 390],
    '6243D': [243, 338, 346, 371],
    '6245D': [243, 359, 367, 402],
  },
}

let createRun, command, advance, retryFlight, orientation, catalogue, step
before(async () => {
  ;({ createRun, command, advance, retryFlight } = await import('../src/game/replay.js'))
  ;({ orientation } = await import('../src/game/rotation.js'))
  ;({ catalogue } = await import('../src/game/catalogue.js'))
  ;({ step } = await import('../src/game/physics.js'))
})

function play(height, code, ticks = recordings[height][code]) {
  const run = createRun(height, code)
  function at(tick, action) {
    advance(run, (tick - run.state.tick) / HZ)
    command(run, action)
  }
  at(ticks[0], 'driveUp')
  if (ticks.length === 4) {
    at(ticks[0], 'twist')
    at(ticks[1], 'square')
  }
  at(ticks.at(-2), code.endsWith('C') ? 'tuck' : 'pike')
  at(ticks.at(-1), 'open')
  advance(run, 4)
  return run
}

test('Every selectable height and code has a playable recording', () => {
  assert.equal(catalogue.length, Object.values(recordings).flatMap(Object.keys).length)
  for (const { height, code } of catalogue) assert.ok(recordings[height][code], height + ' m ' + code)
  assert.throws(() => createRun(3, '6245D'), RangeError)
  assert.throws(() => createRun(10, '5152B'), RangeError)
})

function distance(a, b) {
  return Math.hypot(...a.map((v, i) => v - b[i]))
}

for (const [h, traces] of Object.entries(recordings))
  for (const code of Object.keys(traces))
    test(h + ' m ' + code + ' holds the declared shape and enters hands first', () => {
      const height = Number(h)
      const { frames, state: s, log } = play(height, code)
      const demo = demonstration(height, code)
      assert.deepEqual(log, demo.log)
      assert.deepEqual(demo.state.result, s.result)
      assert.equal(s.phase, 'done')
      assert.equal(s.code, code)
      assert.equal(s.peakFold, 1)
      assert.ok(Math.abs(s.result.error) < 5 && Math.abs(s.result.twistError) < 8)
      assert.ok(s.result.points > 0 && s.result.points <= s.dd * 30)
      const release = frames[s.launchTick]
      assert.equal(release.twist, 0)
      assert.equal(release.tilt, 0)
      assert.equal(release.momentum, s.momentum)
      assert.equal(s.running, s.dive.direction === 1 || (s.dive.direction === 3 && height === 3))
      assert.equal(s.facing, [1, 3].includes(s.dive.direction) ? 1 : -1)
      assert.equal(Math.sign(s.momentum), [1, 4].includes(s.dive.direction) ? 1 : -1)
      const flight = frames.slice(s.launchTick, s.contactTick)
      if (s.twistTarget) {
        const turning = flight.find((f) => f.tilt > 0.259)
        assert.ok(turning && turning.fold < 0.25)
        for (const side of flightPose(turning).sides) {
          assert.ok(side.wrist[2] * side.shoulder[2] < 0, 'forearms across the chest')
          assert.ok(Math.abs(side.elbow[0]) < 0.13, 'elbows held close')
        }
        assert.equal(flight.at(-1).tilt, 0)
      }
      const held = flight.find((f) => f.grip === 1 && f.fold === 1)
      assert.ok(held)
      const pose = flightPose(held)
      if (code.endsWith('C')) {
        assert.equal(held.tuck, 1)
        for (const { hip, elbow, knee, wrist, palm, fingers, ankle } of pose.sides) {
          assert.ok(distance(elbow, hip) < distance(elbow, knee))
          assert.ok(distance(ankle, hip) < 0.22 && distance(ankle, hip) > 0.16, 'heels close to the seat')
          const forearm = wrist.map((v, i) => v - elbow[i])
          const handAxis = palm.map((v, i) => v - wrist[i])
          const dot = handAxis.reduce((sum, v, i) => sum + v * forearm[i], 0)
          assert.ok(
            dot / Math.hypot(...forearm) / Math.hypot(...handAxis) > Math.cos(Math.PI / 9),
            'neutral wrist',
          )
          assert.ok(Math.abs(palm[2]) < Math.abs(wrist[2]), 'curl inwards')
          const shin = ankle.map((v, i) => v - knee[i])
          for (const hand of [wrist, palm, fingers]) {
            const t = shin.reduce((sum, v, i) => sum + (hand[i] - knee[i]) * v, 0) / Math.hypot(...shin) ** 2
            assert.ok(Math.abs(t - 0.5) < 0.05, 'grip around the middle of the shin')
            const radius = distance(
              hand,
              knee.map((v, i) => v + t * shin[i]),
            )
            assert.ok(radius > 0.05 && radius < 0.074, 'wrap the surface of the shin')
          }
        }
        const unfolding = frames.find((f) => f.tick > s.openTick && !f.tuck)
        assert.ok(unfolding.fold > 0.45)
      } else assert.equal(Math.abs(pose.kneeBend), 0)
      for (let i = 1; i < flight.length; i++) {
        const a = flight[i - 1],
          b = flight[i]
        assert.ok(Math.abs(b.angle - a.angle) < 0.35)
        assert.ok(b.twist >= a.twist && b.twist - a.twist < 0.32)
        assert.ok(Math.abs(b.fold - a.fold) < 0.11)
      }
      assert.ok(s.clearance.head > 0 && s.clearance.hand >= 0 && s.clearance.foot >= 0)
      assert.ok(['fingers', 'palm'].includes(s.firstContact))
      assert.equal(frames[s.contactTick].reach, 1)
      assert.deepEqual(flight.at(-1).wetAt, {})
      assert.ok(s.contactTick < s.wetAt.head && s.wetAt.head < s.wetAt.hip && s.wetAt.hip < s.wetAt.toes)
      assert.ok(s.submergedTick >= s.wetAt.toes)
      assert.equal(frames[s.submergedTick].immersion, 1)
    })

test('A whole missing twist has the same orientation but fails the declared dive', () => {
  const { state, frames } = play(3, '5154B')
  const s = { ...frames[state.contactTick - 1] }
  const axis = [1, 0, 0]
  const normal = orientation(s)(axis)
  s.twist -= 2 * Math.PI
  assert.ok(distance(normal, orientation(s)(axis)) < 1e-10)
  step(s)
  assert.equal(s.contactTick, state.contactTick)
  assert.ok(Math.abs(s.result.error) < 2)
  assert.ok(s.result.twistError < -350)
  assert.equal(s.result.points, 0)
  assert.equal(s.result.failed, true)
})

test('A poor opening stays short or long and a missed dive stays failed', () => {
  const early = play(3, '109C', [480, 635])
  const late = play(3, '109C', [480, 648])
  const miss = play(3, '109C', [480, 610])
  assert.ok(early.state.result.error < -45 && early.state.result.points > 0)
  assert.ok(late.state.result.error > 30 && late.state.result.points > 0)
  assert.ok(miss.state.result.failed && miss.state.result.points === 0)
  const twist = play(10, '6245D', [243, 317, 325, 401])
  assert.ok(twist.state.result.twistError < -90 && twist.state.result.failed)
  const retry = retryFlight(twist)
  assert.equal(retry.state.code, '6245D')
  assert.equal(retry.state.twistTick, null)
  assert.equal(retry.state.momentum, twist.state.momentum)
  command(retry, 'twist')
  advance(retry, 99 / HZ)
  command(retry, 'square')
  advance(retry, 8 / HZ)
  command(retry, 'pike')
  advance(retry, 35 / HZ)
  command(retry, 'open')
  advance(retry, 4)
  assert.deepEqual(retry.state.result, play(10, '6245D').state.result)
})

for (const code of ['6243D', '6245D'])
  test(code + ' hands stay planted as feet rise, balance, and push off', () => {
    const { frames, state } = play(10, code)
    for (let i = 0; i <= state.launchTick; i++) {
      const s = i === state.launchTick ? frames[i] : approachPose(frames[i]).supported
      const pose = flightPose(s)
      for (const side of pose.sides) {
        const [x, y] = orientation(s)(side.fingers.map((v, k) => v - (pose.centre[k] || 0)))
        const [px, py] = orientation(s)(side.palm.map((v, k) => v - (pose.centre[k] || 0)))
        assert.ok(Math.abs(s.x + x + 0.11) < 1e-6)
        assert.ok(Math.abs(s.x + px + 0.03) < 1e-6)
        assert.ok(Math.abs(s.y - py - 10 - 0.016) < 1e-6)
        assert.ok(Math.abs(s.y - y - 10 - 0.016) < 1e-6)
      }
      if (i === 0) assert.ok(pose.lean > 1.3)
      if (i === 150) assert.equal(pose.lean, 0)
    }
    assert.ok(state.steadyTicks >= HZ / 2)
    assert.equal(state.movedHandTick, null)
    assert.equal(state.feetDownTick, null)
  })

test('6245D bends the knees and kicks out over the pool before hand release', () => {
  const { state, frames } = play(10, '6245D')
  const bend = (ticks) => flightPose(approachPose(frames[state.launchTick - ticks]).supported).kneeBend
  assert.ok(bend(19) < -1.8 && bend(5) > -0.5)
  const release = frames[state.launchTick]
  const pose = flightPose(release)
  assert.equal(Math.abs(pose.kneeBend), 0)
  assert.ok(release.angle + pose.lean < -Math.PI - 1, 'shoulders already tipped at release')
  const [x, y] = orientation(release)(pose.toes.map((v, i) => v - pose.centre[i]))
  assert.ok(release.x + x > 1.3 && release.y - y > 11, 'legs extend clear of the edge')
})

test('Forward and reverse sets differ at release and retain the observed flight times', () => {
  // Side views from the 2021 Chinese National Games. Allow one broadcast frame.
  for (const [height, code, time] of [
    [3, '109C', 1.56],
    [10, '109C', 1.7],
    [3, '5353B', 1.59],
    [10, '6245D', 1.42],
  ]) {
    const { state, frames } = play(height, code)
    assert.ok(Math.abs((state.contactTick - state.launchTick) / HZ - time) < 0.04)
    const release = frames[state.launchTick]
    const pose = flightPose(release)
    const trunk = release.angle + pose.lean
    if (code === '109C') assert.ok(height === 3 ? trunk > 1.1 : trunk > 0.4 && trunk < 0.65)
    if (code === '5353B') {
      assert.ok(trunk < -0.6 && pose.kneeBend < -0.9)
      assert.equal(Math.abs(flightPose(frames[state.launchTick + 20]).kneeBend), 0)
    }
  }
})

test('Steering distinguishes moving a hand from bringing the feet back to the platform', () => {
  for (const direction of ['right', 'left']) {
    const run = createRun(10, '6243D')
    command(run, direction)
    advance(run, 0.8)
    command(run, 'centre')
    advance(run, 1.1)
    const { state, frames } = run
    if (direction === 'right') {
      assert.ok(state.movedHandTick > 0)
      assert.equal(state.feetDownTick, null)
    } else {
      assert.equal(state.movedHandTick, null)
      assert.ok(state.feetDownTick > state.lossTick)
      const f = approachPose(frames[state.feetDownTick]).supported
      const p = flightPose(f)
      const [dx, dy] = orientation(f)(p.toes.map((v, i) => v - p.centre[i]))
      assert.ok(Math.abs(f.y - dy - 10.01) < 1e-5 && f.x + dx < 0)
    }
  }
})

for (const [code, boardTime, platformTime] of [
  ['207C', 1.47, 1.77],
  ['307C', 1.59, 1.72],
  ['407C', 1.41, 1.64],
]) {
  for (const h of [3, 10]) {
    test(
      h + ' m ' + code + ' carries the planted pose into flight and follows the broadcast timing',
      async () => {
        const { pivot, releasePose } = await import('../src/game/physics.js')
        const { link, hip } = await import('../src/game/pose.js')
        const { frames, state: s } = play(h, code)
        const { launchTick: zero } = s
        const span = 2.56
        for (const f of frames.slice(zero - s.plan.contact, zero)) {
          const { x, y, legs } = approachPose(f, 3.35, span)
          assert.deepEqual(legs[0], legs[1])
          const [thigh, bend, foot] = legs[0]
          const toes = link(link(link(hip, thigh, 0.445), thigh + bend, 0.427), foot, 0.142)
          assert.ok(Math.abs(x + f.facing * toes[0] - pivot(f)) < 1e-6, 'fixed support')
          const u = 1 + pivot(f) / span
          const depth = y + toes[1] + f.board * u * u * (1.41 - 0.41 * u)
          assert.ok(depth < 0 && depth > -0.05, 'toe on the sloping surface')
          if (h === 10) assert.equal(f.board, 0)
        }

        const release = frames[zero]
        const plant = approachPose(release, 3.35, span)
        const pose = flightPose(release)
        assert.ok(Math.abs(plant.lean - release.angle - pose.lean) < 1e-6)
        assert.ok(Math.abs(plant.legs[0][0] + release.angle - pose.legAngle) < 1e-6)
        assert.ok(Math.abs(plant.legs[0][1] - pose.kneeBend) < 1e-6)
        assert.ok(Math.abs(plant.legs[0][2] + release.angle - pose.footAngle) < 1e-6)
        const arm = pose.handAngle - release.angle
        assert.ok(Math.cos(plant.arms[0] + plant.bend - arm) > 0.99999)
        const before = frames[zero - 1]
        const last = approachPose(before, 3.35, span)
        const supported = { ...before, ...releasePose(before, -1) }
        const [dx, dy] = orientation(supported)(flightPose(supported).centre)
        assert.ok(last.x + dx < release.x && h - last.y - dy < release.y, 'mass centre rising and moving out')
        assert.ok(Math.abs((s.contactTick - zero) / HZ - (h === 3 ? boardTime : platformTime)) < 0.04)

        const early = frames[zero + 14]
        const legs = flightPose(early)
        if (code === '407C') {
          assert.ok(Math.abs(pose.kneeBend) < 0.08)
          if (h === 3) {
            assert.ok(frames[s.idealDrive].board < -0.6)
            assert.ok(plant.lean > 1.25 && Math.abs(arm) < 0.32, 'hands low on the rebound')
            assert.ok(approachPose(frames[zero - 12]).lean > 0.4)
          } else {
            assert.ok(plant.lean > 0.45 && plant.lean < 0.75 && arm > 1.55 && arm < 2.1)
            assert.ok(early.ankleFlex === 0 && early.fold > 0.6)
          }
          assert.ok(s.openTick - zero < 1.1 * HZ)
          assert.ok(frames[s.contactTick].fold > 0.1, 'legs trail the hands')
        } else {
          assert.ok(plant.lean < -0.15 && Math.cos(arm) < -0.85)
          if (h === 10) assert.ok(pose.kneeBend < -0.65)
          if (code === '307C' && h === 10) assert.ok(approachPose(frames[zero - 32]).arms[0] < -1.7)
          if (code === '307C' && h === 3) assert.ok(s.plan.hurdle > 100 && s.plan.contact < 60)
          assert.ok(legs.legAngle - early.angle > 1.3 && early.grip === 0, 'knees lead the hands')
          const [, hand] = orientation(early)(legs.wrist.map((v, i) => v - legs.shoulder[i]))
          assert.ok(hand < -0.3, 'hands still above shoulders')
          const kick = frames.find((f) => f.tick > s.openTick && f.tuck === 0)
          const straight = flightPose(kick)
          const [out] = orientation(kick)(straight.ankle)
          assert.ok(out * s.facing > 0.7, 'straight legs project in front of the hips')
          assert.ok(kick.reach === 0 && kick.grip === 0 && kick.fold < 0.6)
          const entry = flightPose(frames[s.contactTick])
          assert.ok(distance(entry.shoulder, entry.wrist) > 0.53, 'arms extended at the water')
        }
      },
    )
  }
}

// First hand contact relative to the last visible frame of support in the
// 2021 Chinese National Games side views. See the game design notes.
const flightTimes = {
  3: { '205B': 1.43, '305B': 1.54, '405B': 1.34, '407B': 1.38, '5152B': 1.5, '5154B': 1.6, '5156B': 1.63 },
  10: { '207B': 1.75, '305C': 1.64, '5253B': 1.73, '5255B': 1.71, '6243D': 1.3 },
}

for (const [height, times] of Object.entries(flightTimes))
  for (const [code, seconds] of Object.entries(times))
    test(height + ' m ' + code + ' matches the supported release and flight within a broadcast frame', () => {
      const { frames, state: s } = play(Number(height), code)
      const release = frames[s.launchTick]
      assert.ok(Math.abs((s.contactTick - s.launchTick) / HZ - seconds) < 0.04)
      const p = flightPose(release)
      const plant = approachPose(release, 3.35)
      if (s.armstand) {
        assert.ok(Math.abs(plant.supported.x - release.x) < 1e-6)
        assert.ok(Math.abs(plant.supported.y - release.y) < 1e-6)
        const lower = orientation(release)(p.toes)
        assert.ok(lower[0] > 0.96 && Math.abs(lower[1]) < 0.2)
        const bend = (ticks) => approachPose(frames[s.launchTick - ticks]).supported.kneeFlex
        assert.ok(bend(21) < 1 && bend(16) > 1.15 && bend(5) < 0.25)
      } else {
        assert.ok(Math.abs(plant.lean - release.angle - p.lean) < 1e-6)
        assert.ok(Math.abs(plant.legs[0][0] + release.angle - p.legAngle) < 1e-6)
        assert.ok(Math.abs(plant.legs[0][1] - p.kneeBend) < 1e-6)
        assert.ok(Math.cos(plant.arms[0] + plant.bend + release.angle - p.handAngle) > 0.99999)
      }
      for (const f of frames.slice(s.launchTick, s.contactTick + 1)) {
        const t = (f.tick - s.launchTick) / HZ
        assert.equal(f.momentum, release.momentum)
        assert.ok(Math.abs(f.y - release.y - release.vy * t + 4.905 * t ** 2) < 1e-8)
      }
    })

test('Forward twisters show the first pike, lengthen, then take a player-controlled second pike', () => {
  let last = Infinity
  for (const code of ['5152B', '5154B', '5156B']) {
    const { state: s, frames } = play(3, code)
    const first = frames[s.launchTick + 38]
    assert.ok(first.fold > 0.95 && first.grip > 0.6)
    assert.equal(first.twist, 0)
    assert.equal(first.pikeTick, null)
    const stretch = frames.find((f) => f.tick > first.tick && f.fold < 0.3)
    assert.ok(stretch.tick < last && stretch.tick < s.squareTick)
    last = stretch.tick
    assert.ok(frames[s.squareTick].fold < 0.01)
    assert.ok(frames[s.openTick].grip === 1 && frames[s.openTick].fold === 1)
  }
})

test('Every backwards rotation carries the dive through the surface and glides in the same direction', () => {
  for (const { height, code, halfTwists, direction } of catalogue) {
    if (direction !== 2 && direction !== 3) continue
    const { state: s, frames } = play(height, code)
    const hit = frames[s.contactTick]
    const full = frames[s.submergedTick]
    const turn = frames[s.submergedTick + 21]
    assert.equal(hit.save, halfTwists % 2 ? 'pike' : 'knee', code)
    assert.ok(Math.abs((hit.y - frames[hit.tick + 1].y) * HZ - hit.impactSpeed) < 0.5)
    assert.ok(full.angle < hit.angle && turn.angle < full.angle && s.angle < turn.angle, code)
    assert.ok((s.x - full.x) * s.facing > 0.5 && s.y < -1.4, code)
    assert.equal(full.kneeFlex, 0)
    assert.equal(frames[s.wetAt.shoulder].scoop, 0)
    const pose = flightPose(full)
    const [toe] = orientation(full)(pose.toes.map((v, i) => v - pose.centre[i]))
    assert.ok(Math.abs(full.x + toe - s.contactX) < 0.32, code)
    if (hit.save === 'knee') {
      assert.ok(turn.arch > 0.1 && turn.chinUp > 0.15)
      assert.ok(turn.kneeFlex > 1.4 && s.kneeFlex < 0.15)
      assert.ok(frames.slice(hit.tick, full.tick).every((f) => !f.kneeFlex))
    } else {
      assert.ok(turn.fold > 0.5 && s.fold < 0.1)
      assert.equal(turn.kneeFlex, 0)
    }
    assert.deepEqual(hit.result, s.result)
    assert.ok(frames.slice(full.tick).every((f) => f.immersion === 1))
  }
})

test('Weak or off-balance armstand launches clear the edge without cancelling a held twist', () => {
  for (const code of ['6243D', '6245D']) {
    for (const steer of ['left', 'right', 'centre']) {
      const run = createRun(10, code)
      advance(run, 160 / HZ)
      command(run, steer)
      advance(run, (run.state.idealDrive - 35 - run.state.tick) / HZ)
      command(run, 'driveUp')
      command(run, 'twist')
      advance(run, 4)
      const s = run.state
      assert.ok(s.clearance.hand >= 0)
      assert.equal(s.squareTick, null)
      assert.equal(s.openTick, null)
      assert.ok(run.frames[s.contactTick].twisting)
      assert.ok(!s.save)
    }
  }
})

test('The forward twisting set cannot release a held twist or earn the second pike', () => {
  for (const code of ['5152B', '5154B', '5156B']) {
    const run = createRun(3, code)
    advance(run, (run.state.idealDrive - 42) / HZ)
    command(run, 'driveUp')
    command(run, 'twist')
    advance(run, 4)
    const hit = run.frames[run.state.contactTick]
    assert.ok(hit.twisting && hit.twist > run.frames[hit.tick - 1].twist)
    assert.equal(hit.squareTick, null)
    assert.equal(hit.pikeTick, null)
    assert.equal(hit.peakFold, 0)
    assert.equal(hit.openTick, null)
    assert.equal(hit.result.points, 0)
  }
})

test('Back and reverse entries draw from the chest or sweep from the ankles to full extension', () => {
  for (const { height, code, direction, halfTwists } of catalogue) {
    if (direction !== 2 && direction !== 3) continue
    const { state: s, frames } = play(height, code)
    const travel = frames.slice(s.openTick, s.contactTick + 1)
    // Distances in the moving shoulder frame. Positive x is in front
    // of the chest and positive y points towards the hips.
    const pass = travel
      .filter((f) => f.reach > 0.05 && f.reach < 0.95)
      .map((f) => {
        const p = flightPose(f)
        const [x, y] = p.wrist.map((v, i) => v - p.shoulder[i])
        assert.ok(Math.abs(distance(p.shoulder, p.elbow) - 0.285) < 1e-6, code)
        assert.ok(Math.abs(distance(p.elbow, p.wrist) - 0.248) < 1e-6, code)
        return [x * Math.cos(p.lean) + y * Math.sin(p.lean), y * Math.cos(p.lean) - x * Math.sin(p.lean)]
      })
    assert.ok(pass.length >= 5, code)
    if (halfTwists === 7) {
      // The last half twist puts the chest into the rotation. Sweep from
      // the ankles towards the water without pulling the arms back in.
      assert.ok(pass[0][0] > 0.5 && pass.at(-1)[1] < -0.5, code)
      assert.ok(pass.every(([x, y], i) => Math.hypot(x, y) > 0.532 && (!i || y < pass[i - 1][1])), code)
    } else {
      assert.ok(pass.every(([x]) => x > 0 && x < 0.33), code)
      const chest = pass.findIndex(([x, y]) => x > 0.1 && y > 0.04 && y < 0.26)
      assert.ok(chest >= 0 && pass.slice(chest).some(([, y]) => y < -0.15), code)
    }
    const hit = flightPose(travel.at(-1))
    assert.ok(distance(hit.shoulder, hit.wrist) > 0.532, code)
    if (!halfTwists) {
      const extension = -(hit.lean + hit.legAngle)
      assert.ok(extension > 0.1 && extension < 0.35, code)
    }
  }
})

test('Backwards entries lock beyond the ears before contact and keep that reach as the head goes under', () => {
  for (const { height, code, direction } of catalogue) {
    if (direction !== 2 && direction !== 3) continue
    const { frames, state } = demonstration(height, code)
    const name = height + ' m ' + code
    for (const f of frames.slice(state.contactTick - 4, state.wetAt.head + 1)) {
      const p = flightPose(f)
      // Measure behind the head in the diver's own frame, including after a half twist.
      const behind = (point) =>
        (p.head[0] - point[0]) * Math.cos(p.lean) + (p.head[1] - point[1]) * Math.sin(p.lean)
      assert.ok(behind(p.elbow) > 0.025, name + ' upper arms clear the ears')
      assert.ok(behind(p.wrist) > 0.06 && behind(p.wrist) < 0.17, name + ' reach behind the head')
      assert.ok(distance(p.shoulder, p.wrist) > 0.532, name + ' elbows extended')
      if (f.tick === state.contactTick) {
        const project = orientation(f)
        const [, drop] = project(p.palm.map((v, i) => v - p.head[i]))
        const [, fingerDrop] = project(p.fingers.map((v, i) => v - p.palm[i]))
        assert.ok(drop > 0.4, name + ' reaching for the water')
        assert.ok(Math.abs(fingerDrop) < 0.012, name + ' flat hands')
      }
    }
  }
})

test('Back and reverse kick-outs open the hips before the diver looks for the water', () => {
  for (const { height, code, direction, halfTwists } of catalogue) {
    if ((direction !== 2 && direction !== 3) || halfTwists) continue
    const { frames, state } = play(height, code)
    const name = height + ' m ' + code
    const release = frames.slice(state.openTick, state.contactTick + 1)
    const sight = release.findIndex((f) => f.chinUp > 0.03)
    const v = release.findIndex((f) => f.grip === 0 && f.fold < 0.55)
    assert.ok(v > 0 && v < sight, name + ' passes through the V first')
    assert.ok(release[sight].reach < 0.8, name + ' opens before the arms lock')
    for (const frame of release.slice(sight)) {
      const pose = flightPose(frame)
      const arch = -(pose.lean + pose.legAngle)
      assert.ok(arch > 0.06 && arch < 0.3, name + ' holds a shallow arch through contact')
      assert.ok(Math.abs(pose.kneeBend) < 0.05, name + ' keeps the legs straight')
    }
    assert.equal(release.at(-1).chinUp, 0, name + ' finishes with the head neutral')
  }
})

test('Entry angle follows the arms at first contact, even when the torso is vertical', async () => {
  const { progress } = await import('../src/game/rotation.js')
  for (const { height, code } of catalogue) {
    const { frames, state } = play(height, code)
    const hit = frames[state.contactTick]
    const pose = flightPose(hit)
    const [dx, dy] = orientation(hit)(pose.wrist.map((v, i) => v - pose.shoulder[i]))
    const degrees = -hit.spinSign * hit.facing * Math.atan2(dx, dy) * 180 / Math.PI
    assert.ok(Math.abs(hit.result.error - degrees) < 1e-6, code)
    assert.equal(hit.result.trace.error, hit.result.error)
    assert.ok(Math.abs(degrees) < 1.1, code + ' vertical arms')
    if (code !== '205B') continue
    const upright = { ...hit, angle: hit.origin + hit.spinSign * hit.target - pose.lean }
    const error = (f) => (progress(f, pose) - f.target) * 180 / Math.PI
    assert.ok(Math.abs(error(upright)) > 5, 'a vertical trunk with sloping arms is off line')
    const tilted = { ...hit, angle: hit.angle - Math.PI / 36 }
    assert.ok(Math.abs(error(tilted) - 5) < 0.01, 'five degrees off shows five degrees')
  }
})

test('The twisting pikes separate the arms, finish the twist long, then catch the legs', () => {
  const spring = demonstration(3, '5353B')
  const platform = demonstration(10, '5255B')
  const at = (run, tick) => run.frames[run.state.launchTick + tick]
  const wrists = flightPose(at(spring, 24)).sides.map((arm) => arm.wrist[1] - arm.shoulder[1])
  assert.ok(Math.min(...wrists) < -0.45 && Math.max(...wrists) > 0.45)
  assert.equal(at(spring, 67).fold, 0)
  assert.ok(at(spring, 96).fold > 0.3 && at(spring, 96).fold < 0.7)
  assert.equal(at(spring, 120).grip, 1)
  assert.ok(at(spring, 158).fold > 0.45 && at(spring, 158).fold < 0.65)
  assert.ok(Math.abs(flightPose(at(platform, 0)).kneeBend) < 0.2)
  assert.equal(at(platform, 96).fold, 0)
  assert.equal(at(platform, 130).grip, 1)
  assert.equal(at(platform, 145).fold, 1)
  for (const { state, frames } of [spring, platform]) {
    const hit = frames[state.contactTick]
    assert.equal(hit.reach, 1)
    assert.ok(hit.fold > 0.1 && hit.fold < 0.23)
    assert.ok(frames[state.wetAt.hip].fold < 0.01)
  }
})

test('Only small release errors settle to square, on every twister', () => {
  for (const { height, code, halfTwists } of catalogue) {
    if (!halfTwists) continue
    const [drive, stop, grip, open] = recordings[height][code]
    for (const delta of [-8, -2, 2, 8]) {
      const run = play(height, code, [drive, stop + delta, grip + delta, open])
      const { state: s, frames } = run
      const release = frames[s.squareTick]
      const sweep = frames.slice(s.squareTick + 1, s.squareTick + 13)
      const near = Math.abs(delta) === 2
      assert.equal(Boolean(sweep[0].twistAssist), near, code)
      assert.equal(sweep.at(-1).twistAssist, null)
      assert.equal(release.twistAssist, null)
      if (!near) {
        assert.ok(s.result.twistError * Math.sign(delta) > 35, code)
        continue
      }
      let previous = release.twist
      for (const f of sweep) {
        assert.ok(f.twist >= previous && f.twist - previous < 0.32)
        assert.ok(f.twist <= s.twistTarget)
        previous = f.twist
      }
      assert.equal(s.result.twistError, 0)
      assert.equal(s.pikeTick, grip + delta)
      assert.equal(s.openTick, open)
      assert.ok(s.peakFold > 0.9)
      assert.equal(retryFlight(run).state.twistAssist, null)
    }
  }
})
