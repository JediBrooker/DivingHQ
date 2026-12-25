// Individual competition, Part Four of the February 2026 regulations.
const { test, before } = require('node:test')
const assert = require('node:assert/strict')
let review, lookupDive
before(async () => {
  ;({ review } = await import('../src/game/referee.js'))
  ;({ lookupDive } = await import('../src/game/catalogue.js'))
})
const call = (trace = {}, code = '107B', h = 3, attempt) =>
  review(lookupDive(h, code), { launchTick: 300, contactTick: 480, ...trace }, attempt)

test('8.4.6–7 distinguish number, definite position, partial shape, and optional free shapes', () => {
  assert.equal(call({ performedNumber: '105' }).failed, true)
  assert.equal(call({ position: 'C' }).cap, 2)
  assert.equal(call({ partialShape: true }).cap, null)
  assert.equal(call({ position: 'B' }, '6243D', 10).cap, null)
  assert.equal(call({ error: 91 }).failed, false)
})

test('8.5 starts, warnings, refusal, and discretionary repeats are distinct', () => {
  assert.equal(call({ secondsAfterWarning: 59.99 }).failed, false)
  assert.equal(call({ secondsAfterWarning: 60 }).failed, true)
  assert.equal(call({ refused: true }).failed, true)
  assert.equal(call({ earlyStart: true }).failed, false)
  assert.equal(call({ earlyStart: true, repeatGranted: true }).repeat, true)
  assert.equal(call({ earlyStart: true, repeatGranted: true }).deduction, 0)
  assert.equal(call({ assistanceConfirmed: true }).findings[0].discretionary, true)
})

test('8.6.1–4 require a restart only once a step or press has begun', () => {
  assert.equal(call({ stopTick: 0, steps: 0 }).restart, false)
  for (const [trace, code] of [
    [{ stopTick: 17, steps: 1, running: true }, '107B'],
    [{ stopTick: 30, pressStarted: true }, '205B'],
  ]) {
    const r = call(trace, code)
    assert.ok(r.restart && !r.failed)
    assert.equal(r.findings[0].tick, trace.stopTick)
    assert.equal(call(trace, code, 3, 2).findings[0].article, '8.6.5.1')
  }
  assert.equal(call({}, '107B', 3, 2).deduction, 2)
})

test('8.6.2 armstand hand movement, feet returning, and body contact can prompt a restart', () => {
  for (const key of ['movedHandTick', 'feetDownTick', 'bodyContactTick']) {
    const t = { [key]: 189 }
    const r = call(t, '6245D', 10)
    assert.ok(r.restart && r.findings[0].discretionary)
    assert.equal(r.findings[0].tick, 189)
    assert.equal(call(t, '6245D', 10, 2).failed, true)
    assert.equal(call({ ...t, allowRecovery: true }, '6245D', 10).restart, false)
  }
  assert.equal(call({ simultaneous: false }, '6245D', 10).failed, false)
})

test('8.6.5.2–4 count actual consecutive two-foot jumps, the hurdle, and simultaneous toe-off', () => {
  const jump = { feet: 2, airborne: true, tick: 90 }
  const jumps = [jump, { ...jump, tick: 165 }]
  assert.equal(call({ jumps }).findings[0].article, '8.6.5.2')
  assert.equal(call({ jumps }, '107B', 10).failed, false)
  for (const middle of [
    { feet: 1, airborne: true },
    { feet: 2, airborne: false },
  ])
    assert.equal(call({ jumps: [jump, middle] }).failed, false)
  assert.equal(call({ jumps: [jump, { feet: 1, airborne: true }, jump] }).failed, false)
  assert.equal(call({ running: true, hurdleFeet: 2 }).failed, true)
  assert.equal(call({ simultaneous: false }).failed, true)
})

test('8.6.5.5 uses the unwrapped twist with the inclusive boundary in either direction', () => {
  for (const sign of [-1, 1]) {
    assert.equal(call({ twistError: sign * 89.999 }, '5154B').failed, false)
    for (const deg of [90, 91, 360]) {
      const r = call({ twistError: sign * deg }, '5154B')
      assert.ok(r.failed)
      assert.equal(r.findings[0].article, '8.6.5.5')
    }
  }
})

test('8.6.5.6–7 use the first head or hand versus first foot, including flat entries', () => {
  const wetAt = { shoulder: 480, toes: 482, palm: 483, head: 484 }
  assert.equal(call({ wetAt }).failed, true)
  assert.equal(call({ wetAt: { ...wetAt, wrist: 481 } }).failed, false)
  assert.equal(call({ wetAt: { ...wetAt, head: 482 } }).failed, false)
  const feet = { ...lookupDive(3, '107B'), headFirst: false }
  assert.equal(review(feet, { wetAt: { ...wetAt, head: 481 } }).findings[0].article, '8.6.5.7')
  assert.equal(review(feet, { armsAbove: 1 }).cap, 4.5)
  assert.equal(call({ armsBelow: 1 }).cap, 4.5)
  assert.equal(call({ armsBelow: 2, position: 'A' }).cap, 2)
})

test('8.6.7.3 flying action needs a quarter or half turn depending on duration', () => {
  for (const [halfSomersaults, min] of [
    [2, 90],
    [3, 180],
  ]) {
    const d = { ...lookupDive(3, '107B'), flying: true, halfSomersaults }
    assert.equal(review(d, { straightDegrees: min - 1 }).cap, 4.5)
    assert.equal(review(d, { straightDegrees: min }).cap, null)
  }
})

test('10.5.3–4 a hand touching is discretionary, a reviewed unsafe dive is capped', () => {
  assert.equal(call({ handContactTick: 345 }).cap, null)
  assert.equal(call({ headClearance: 0.02 }).cap, null)
  assert.equal(call({ unsafeReview: true }).cap, 2)
})
