const { test } = require('node:test')
const assert = require('node:assert/strict')

test('The clock, replay and second opening preserve take-off across frame rates', async () => {
  const { createRun, advance, retryFlight, replayAt, command } = await import('../src/game/replay.js')
  for (const height of [3, 10]) {
    const outcomes = []
    for (const fps of [30, 60, 120]) {
      const run = createRun(height)
      const drive = Math.round((height === 3 ? 4 : 2.2) * fps)
      for (let i = 0; i < fps * 8; i++) {
        if (i === drive) command(run, 'driveUp')
        if (i === drive + fps * 0.1) command(run, 'pike')
        if (i === drive + fps * 1.4) command(run, 'open')

        advance(run, 1 / fps)
      }
      const { state, frames } = run
      assert.equal(state.phase, 'done')
      assert.deepEqual(replayAt(run, state.tick).result, state.result)
      assert.equal(replayAt(run, state.launchTick).phase, 'flight')
      const next = retryFlight(run)
      assert.equal(next.state.vy, state.vy)
      assert.equal(next.state.tick, state.launchTick)
      assert.equal(next.state.angle, frames[state.launchTick].angle)
      assert.equal(next.state.openTick, null)
      outcomes.push([state.result, state.tick, state.x, state.y, state.angle])
    }
    assert.deepEqual(outcomes[0], outcomes[1])
    assert.deepEqual(outcomes[1], outcomes[2])
  }
})

test('A second pointer cannot release a held pike and interruption disarms it', async () => {
  const { controls } = await import('../src/game/input.js')
  const events = []
  const pad = controls(
    (a) => events.push('hold ' + a),
    (a) => events.push('up ' + a),
    () => events.push('pause'),
  )
  pad.down(1, 'pike')
  pad.down(2, 'pike')
  pad.up(2)
  pad.cancel(1)
  pad.up(1)
  pad.down('KeyP', 'pike')
  pad.down('KeyP', 'pike')
  pad.up('KeyP')
  assert.deepEqual(events, ['hold pike', 'pause', 'hold pike', 'up pike'])
})

test('The next control works even when two inputs land between display frames', async () => {
  const { createRun, advance, command } = await import('../src/game/replay.js')
  const run = createRun(3)
  advance(run, run.state.idealDrive / 120)
  command(run, 'driveUp')
  assert.equal(run.state.driveTick, run.state.idealDrive)
  command(run, 'pike')
  advance(run, 1.3)
  command(run, 'open')
  assert.equal(run.state.openTick, run.state.idealDrive + 156)
  assert.equal(run.state.pressed, false)
  advance(run, 3)
  assert.equal(run.state.reach, 1)
})

test('Watch 107B uses a real input trace with a hands-first entry at each height', async () => {
  const { demonstration, advance, command, createRun } = await import('../src/game/replay.js')
  for (const h of [3, 10]) {
    const demo = demonstration(h)
    assert.ok(Math.abs(demo.state.result.error) < 5)
    assert.deepEqual(
      demo.log.inputs.map((i) => i.action),
      ['driveUp', 'pike', 'open'],
    )
    const replay = createRun(h)
    for (const input of demo.log.inputs) {
      advance(replay, (input.tick - replay.state.tick) / 120)
      command(replay, input.action)
    }
    advance(replay, 4)
    assert.deepEqual(replay.frames, demo.frames)
  }
})

test('Quarter speed continues through the waterline until the feet pass through', async () => {
  const { demonstration, createRun, advancePractice, command } = await import('../src/game/replay.js')
  const { HZ } = await import('../src/game/physics.js')
  for (const height of [3, 10]) {
    const demo = demonstration(height)
    const run = createRun(height)
    const { launchTick, contactTick } = demo.state
    const wallTime = (t) => (t <= launchTick ? t / HZ : (launchTick + 4 * (t - launchTick)) / HZ)
    let current = 0
    for (const { tick, action } of demo.log.inputs) {
      advancePractice(run, wallTime(tick) - current, 0.25)
      current = wallTime(tick)
      command(run, action)
    }
    advancePractice(run, wallTime(contactTick) - current, 0.25)
    assert.equal(run.state.contactTick, contactTick)
    for (let i = 0; i < 60; i++) advancePractice(run, 1 / 60, 0.25)
    assert.equal(run.state.tick, contactTick + 30)
    assert.equal(run.state.immersion, 1)
  }
})

test('Holding a shape or twist through impact never inserts a release, even after a weak drive', async () => {
  const { createRun, advance, command, retryFlight } = await import('../src/game/replay.js')
  const { HZ } = await import('../src/game/physics.js')
  for (const [height, code, action] of [
    [3, '107B', 'pike'],
    [3, '109C', 'tuck'],
    [10, '109C', 'tuck'],
    [3, '207C', 'tuck'],
    [10, '207C', 'tuck'],
    [3, '307C', 'tuck'],
    [10, '307C', 'tuck'],
    [3, '407C', 'tuck'],
    [10, '407C', 'tuck'],
    [3, '5353B', 'twist'],
    [10, '6245D', 'twist'],
    [3, '5353B', 'pike'],
  ]) {
    for (const early of [0, 45]) {
      const run = createRun(height, code)
      const { state, frames } = run
      advance(run, (state.idealDrive - early) / HZ)
      command(run, 'driveUp')
      if (state.twistTarget && action === 'pike') {
        command(run, 'twist')
        advance(run, (564 - state.tick) / HZ)
        command(run, 'square')
      }
      command(run, action)
      advance(run, 4)
      const hit = frames[state.contactTick]
      assert.equal(state.phase, 'done')
      assert.equal(hit.openTick, null)
      assert.equal(hit.reach, 0)
      assert.notEqual(hit.result.hint, 'clean')
      if (action === 'twist') {
        assert.equal(hit.squareTick, null)
        assert.ok(hit.twisting && hit.twist > frames[hit.tick - 1].twist)
        assert.equal(hit.tilt, 0.26)
      } else {
        assert.ok(hit.pressed)
        assert.equal(hit.fold, 1)
        assert.equal(hit.grip, 1)
        assert.equal(hit.tuck, action === 'tuck' ? 1 : 0)
        assert.equal(frames[hit.tick + 5].fold, 1)
      }
      command(run, action === 'twist' ? 'square' : 'open')
      assert.equal(run.log.inputs.at(-1).action, action)
      const retry = retryFlight(run)
      assert.ok(!retry.state.pressed && !retry.state.twisting)
    }
  }
})

test('Releasing at or past the predicted entry still takes time to open', async () => {
  const { createRun, advance, command } = await import('../src/game/replay.js')
  const { HZ } = await import('../src/game/physics.js')
  for (const offset of [-1, 0, 1]) {
    const run = createRun(3, '109C')
    const s = run.state
    advance(run, (s.idealDrive - 45) / HZ)
    command(run, 'driveUp')
    command(run, 'tuck')
    advance(run, (s.launchTick - s.tick) / HZ)
    const release = s.entryTick + offset
    advance(run, (release - s.tick) / HZ)
    command(run, 'open')
    advance(run, 1 / HZ)
    assert.equal(s.openTick, release)
    assert.ok(s.tuck > 0.95 && s.grip < 1 && s.grip > 0.95)
    assert.equal(s.reach, 0)
    advance(run, 2)
    assert.equal(s.phase, 'done')
    assert.ok(Number.isFinite(s.result.error))
    assert.ok(s.contactTick > release)
  }
})

test('An overlapping press takes over only on release and an early tap leaves no queued action', async () => {
  const { controls } = await import('../src/game/input.js')
  const events = []
  const pad = controls(
    (action) => events.push('start ' + action),
    (action) => events.push('end ' + action),
    () => events.push('cancel'),
  )
  pad.down(1, 'drive')
  pad.down(2, 'twist', 'drive')
  pad.up(2)
  assert.deepEqual(events, ['start drive'])
  pad.down(3, 'twist', 'drive')
  pad.up(1)
  assert.deepEqual(events, ['start drive', 'end drive', 'start twist'])
  pad.down(4, 'pike', 'twist')
  pad.cancel(3)
  pad.up(4)
  assert.deepEqual(events, ['start drive', 'end drive', 'start twist', 'cancel'])
})

test('Slower practice brings the last standing dip into view before take-off at any frame rate', async () => {
  const { advancePractice, createRun } = await import('../src/game/replay.js')
  const { HZ } = await import('../src/game/physics.js')
  for (const [height, code, dip] of [
    [3, '205B', 231],
    [3, '405B', 215],
    [10, '307C', 200],
    [10, '407C', 221],
  ]) {
    const live = createRun(height, code)
    advancePractice(live, live.state.launchTick / HZ, 1)
    assert.equal(live.state.phase, 'flight')
    for (const speed of [0.25, 0.5]) {
      const times = []
      for (const fps of [30, 60, 120]) {
        const run = createRun(height, code)
        const now = () => run.state.tick + run.remainder
        advancePractice(run, 1, speed)
        assert.equal(now(), HZ, code + ' preparation at full speed')
        for (let i = 0; i < fps; i++) advancePractice(run, 1 / fps, speed)
        assert.ok(now() < live.state.launchTick, code + ' slows before the final push')
        times.push(now())
        while (now() < dip - 3) advancePractice(run, 1 / fps, speed)
        const from = now()
        advancePractice(run, 0.1, speed)
        assert.ok(Math.abs(now() - from - 0.1 * HZ * speed) < 1e-6)
      }
      assert.ok(Math.max(...times) - Math.min(...times) < 1e-6)
    }
  }
})
