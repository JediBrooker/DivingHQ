// Known individual results and boundaries from the Phase 4 contract.
const { test, before } = require('node:test')
const assert = require('node:assert/strict')
let scoreDive, settle, judge, profiles, lookupDive, demonstration
before(async () => {
  ;({ scoreDive, settle, judge, profiles } = await import('../src/game/judging.js'))
  ;({ lookupDive } = await import('../src/game/catalogue.js'))
  ;({ demonstration } = await import('../src/game/replay.js'))
})
const eight = Array(7).fill(8)
const pay = (marks, trace = {}, attempt = 1, dive = lookupDive(3, '107B')) =>
  settle(dive, trace, marks, attempt)

test('9.1.5 official examples, ties, and recorded 107B and 109C totals', () => {
  for (const n of [5, 7]) {
    const d = { ...lookupDive(3, '107B'), dd: 2 }
    const r = pay([8, ...Array(n - 2).fill(7.5), 7], {}, 1, d)
    assert.equal(r.kept, 22.5)
    assert.equal(r.points100, 4500)
    assert.equal(r.slots.filter((s) => s.dropped).length, n - 3)
  }
  assert.equal(pay([7, 7, 7, 6.5, 6.5, 7, 7.5]).points100, 6510)
  const nines = Array(7).fill(9)
  assert.equal(pay(nines, {}, 1, lookupDive(3, '109C')).points100, 10260)
  assert.equal(pay(nines, {}, 1, lookupDive(10, '109C')).points100, 9990)
  assert.equal(pay(eight).slots.filter((s) => !s.dropped).length, 3)
})

test('Apply limits and the single restart adjustment to each mark before cancellation', () => {
  assert.equal(pay(eight).points100, 7440)
  assert.equal(pay(eight, {}, 2).points100, 5580)
  assert.equal(pay(eight, { position: 'C' }).points100, 1860)
  assert.equal(pay(eight, { armsBelow: 1 }).points100, 4185)
  assert.equal(pay(eight, { twistError: 90 }).points100, 0)
  assert.deepEqual(
    pay([0, 0.5, 1, 2.5, 5, 7, 10], { armsBelow: 1 }, 2).slots.map((s) => s.value),
    [0, 0, 0, 0.5, 2.5, 2.5, 2.5],
  )
  assert.equal(pay(eight, { running: true, steps: 1, stopTick: 4 }).points, null)
})

test('Reject invalid awards before failures or caps can hide them', () => {
  for (const v of [null, NaN, Infinity, -0.5, 10.5, 0.2, '8', '']) {
    assert.throws(() => pay([v, ...eight.slice(1)], { twistError: 100 }), RangeError)
  }
  assert.throws(() => pay(eight.slice(1)), RangeError)
  assert.throws(() => pay(Array(7)), RangeError)
})

test('10.5.4.2 unsafe votes cap only the voters until a majority', () => {
  const vote = (n) =>
    pay(
      eight.map((award, i) => ({ award, unsafe: i < n })),
      { headTick: 321 },
    )
  assert.equal(vote(3).points100, 5580)
  assert.equal(vote(3).slots.filter((s) => s.value === 2).length, 3)
  assert.equal(vote(4).points100, 1860)
  assert.ok(vote(4).slots.every((s) => s.value <= 2))
  assert.equal(vote(4).findings[0].article, '10.5.4.2.2')
  assert.equal(vote(4).findings[0].tick, 321)
})

test('Independent repeatable impressions ignore difficulty, rank, and underwater action', () => {
  const d = lookupDive(3, '109C')
  const t = { error: 12, twistError: 3, splash: 0.45, launchFault: 0.3 }
  const a = scoreDive(d, t),
    b = scoreDive({ ...d, dd: 3.7 }, { ...t, rank: 3, underwaterTurn: 0.4, preparation: 1 })
  assert.deepEqual(a.slots, b.slots)
  assert.deepEqual(a, scoreDive(d, t))
  assert.equal(a.slots.length, 7)
  // Judges can agree at a particular angle. Across different lines
  // the panel must diverge, without any per-attempt random variation.
  const awards = [12, 15, 18].map((error) => scoreDive(d, { ...t, error }).slots)
  assert.ok(awards.some((slots) => new Set(slots.map((s) => s.value)).size > 1))
  assert.ok(a.points > b.points)
  assert.ok(a.slots.every((s) => s.value >= 0 && s.value <= 10 && Number.isInteger(s.value * 2)))
  assert.ok(scoreDive(d, { ...t, splash: 1.2 }).kept < a.kept)
  assert.ok(scoreDive(d, { ...t, footOffset: 1 }).kept < a.kept)
})

test('10.1–10.6 prescribed faults each cost 0.5–2, with no second charge for a capped error', () => {
  const d = lookupDive(3, '5154B')
  for (const p of profiles) {
    for (const key of [
      'startFault',
      'standingLift',
      'approachFault',
      'launchFault',
      'supportedTwist',
      'shapeFault',
      'armFault',
    ]) {
      const verdict = judge({ [key]: 1 }, d, p)
      assert.ok(verdict.award >= 8 && verdict.award <= 9.5, key)
      assert.equal(verdict.deductions.length, 1)
    }
    assert.equal(judge({ armFault: 1, armsBelow: 1 }, d, p).deductions.length, 0)
    assert.equal(judge({ handContactTick: 42 }, d, p).unsafe, false)
    assert.ok(judge({ handContactTick: 42 }, d, p).award < 10)
    assert.ok(judge({ partialShape: true }, d, p).award < 10)
  }
  assert.ok(scoreDive(d, { headClearance: 0.01 }).slots.every((s) => s.value <= 2))
  assert.ok(scoreDive(d, { partialShape: true }).points > 2 * d.dd * 3)
  assert.equal(scoreDive(d, { position: 'C' }).cap, 2)
  assert.equal(scoreDive(lookupDive(10, '6243D'), { position: 'C' }).cap, null)
})

test('Real attempts retain evidence through the last visible body part and ignore the subsequent underwater turn', async () => {
  const { catalogue } = await import('../src/game/catalogue.js')
  for (const { height, code } of catalogue) {
    const { frames, state } = demonstration(height, code)
    const r = state.result
    assert.equal(r.trace.endTick, state.submergedTick)
    assert.equal(r.trace.contactTick, state.contactTick)
    assert.ok(r.trace.footTick >= state.contactTick)
    assert.ok(r.trace.footTick <= r.trace.endTick)
    assert.equal(r.cap, null, code)
    assert.equal(r.failed, false)
    assert.equal(r.slots.filter((j) => !j.dropped).length, 3)
    assert.ok(r.kept >= 24, code)
    assert.deepEqual(frames[state.submergedTick].result, r)
    assert.ok(r.slots.flatMap((j) => j.deductions).every((d) => d.tick <= state.submergedTick && d.tick >= 0))
    if (code.endsWith('C')) assert.equal(r.trace.position, 'C', code)
  }
})

test('The armstand referee stops practice, carries one deduction, then fails a second interruption', async () => {
  const { createRun, advancePractice, command, restartDive, advance } = await import('../src/game/replay.js')
  for (const steering of ['left', 'right']) {
    const run = createRun(10, '6245D')
    command(run, steering)
    advancePractice(run, 2, 1)
    assert.ok(run.state.result.restart)
    assert.equal(run.state.result.points, null)
    assert.equal(run.state.tick, run.state.result.findings[0].tick)
    const second = restartDive(run)
    command(second, steering)
    advancePractice(second, 2, 1)
    assert.ok(second.state.result.failed && !second.state.result.restart)
    assert.equal(second.state.result.points, 0)
    const success = restartDive(run)
    for (const { tick, action } of demonstration(10, '6245D').log.inputs) {
      advance(success, (tick - success.state.tick) / 120)
      command(success, action)
    }
    advance(success, 4)
    assert.equal(success.state.result.deduction, 2)
    for (const slot of success.state.result.slots) assert.equal(slot.value, slot.award - 2)
  }
})

test('Recognise held positions independently of opening, and distinguish partial shape changes from the cap', async () => {
  const { classifyShape } = await import('../src/game/observations.js')
  const d = lookupDive(3, '107B')
  const base = { peak: 1, grip: 1, held: 40, toeFault: 0 }
  const assess = (bent, straight) => scoreDive(d, classifyShape({ ...base, bent, straight }, d))
  assert.equal(assess(40, 0).cap, 2)
  assert.equal(assess(0, 40).kept, 30)
  const partial = assess(12, 28)
  assert.equal(partial.cap, null)
  assert.equal(partial.slots[0].deductions[0].article, '10.1.5')
  assert.ok(partial.kept < 30 && partial.kept > 6)
})

test('Judge the visible entry line, including excessive arch, only once for a related splash', () => {
  const d = lookupDive(3, '207C')
  const clean = judge({ entryBend: 0.06 }, d)
  const curved = judge({ entryBend: 0.35, hipTick: 201, contactTick: 188, splash: 0.2 }, d)
  assert.equal(clean.award, 10)
  assert.ok(curved.award < clean.award)
  assert.equal(curved.deductions.length, 1)
  assert.equal(curved.deductions[0].tick, 201)
})

test('A small surface ripple allows an excellent award and visible spray points to the surface replay', () => {
  const d = lookupDive(10, '207C')
  const clean = scoreDive(d, { error: 0, splash: 0.235, footOffset: 0.02, entryBend: 0.04 })
  assert.equal(clean.kept, 30)
  const splash = judge({ contactTick: 440, endTick: 459, splash: 0.61 }, d)
  assert.equal(splash.deductions[0].reason, 'splash')
  assert.equal(splash.deductions[0].tick, 459)
})
