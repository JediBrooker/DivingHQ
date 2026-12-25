// Phase 5. Treat watching and skipping as two views of the same event.
const { test, before } = require('node:test')
const assert = require('node:assert/strict')

let game, opponents, events, validateList
before(async () => {
  game = await import('../src/game/competition.js')
  opponents = await import('../src/game/opponents.js')
  ;({ events, validateList } = await import('../src/game/lists.js'))
})

test('Four individual finals draw twelve starters and queue one dive per round in the same order', () => {
  for (const [event, { preset }] of Object.entries(events)) {
    const m = game.createCompetition(event, 'final', {}, 123)
    assert.equal(m.stage, 'final')
    assert.equal(m.order.length, 12)
    assert.equal(new Set(m.order).size, 12)
    assert.deepEqual(m.order, game.createCompetition(event, 'final', {}, 123).order)
    for (const athlete of m.field) assert.ok(validateList(event, athlete.lists.final).valid)
    const dives = []
    for (let round = 1; round <= preset.length; round++) {
      for (const id of m.order) {
        const turn = game.currentTurn(m)
        assert.equal(turn.id, id)
        assert.equal(turn.round, round)
        if (!id) dives.push(turn.code)
        game.record(m, turn.key, 7300)
        assert.throws(() => game.record(m, turn.key, 7300))
      }
    }
    assert.deepEqual(dives, preset)
    assert.equal(game.currentTurn(m), null)
    assert.equal(game.table(m).filter((r) => r.rank === 1).length, 12)
  }
})

test('Rival inputs use the same simulation and scoring whether skipped or watched', () => {
  for (const event of Object.keys(events)) {
    const a = game.createCompetition(event, 'full', {}, 12)
    const b = structuredClone(a)
    assert.equal(a.order.length, 24)
    assert.notDeepEqual(a.order, game.createCompetition(event, 'full', {}, 13).order)
    for (const athlete of a.field)
      for (const stage of game.stages) assert.ok(validateList(event, athlete.lists[stage]).valid)
    const scores = new Set()
    for (let i = 0; i < 24; i++) {
      const t = game.currentTurn(a)
      if (t.id === 0) {
        game.record(a, t.key, 6800)
        game.record(b, t.key, 6800)
        continue
      }
      const run = opponents.rivalDive(a, t)
      assert.equal(run.state.code, t.code)
      assert.ok(run.log.inputs.length >= 3)
      assert.equal(run.state.result.slots.length, 7)
      scores.add(run.state.result.points100)
      game.record(a, t.key, run.state.result.points100)
      game.skipRival(b)
      assert.deepEqual(a, b)
    }
    assert.ok(scores.size > 5)
  }
})

test('Part Four 4.1.10 and 4.1.12 keep all tied qualifiers, replacing only a short field', () => {
  for (const cut of [18, 12]) {
    const rows = Array.from({ length: 24 }, (_, i) => ({ id: i, rank: i + 1 }))
    rows[cut].rank = cut
    const tied = game.qualifiers(rows, cut)
    assert.equal(tied.length, cut + 1)
    assert.equal(game.qualifiers(rows, cut, [1]).length, cut)
    rows[cut + 2].rank = cut + 2
    const replacements = game.qualifiers(rows, cut, [1, 3])
    assert.equal(replacements.length, cut + 1)
    assert.ok(replacements.every((r) => ![1, 3].includes(r.id)))
    assert.deepEqual(
      replacements.slice(-2).map((r) => r.id),
      [cut + 1, cut + 2],
    )
  }
})

function stage(m, playerScore, now = 250) {
  const played = []
  let t
  while ((t = game.currentTurn(m))) {
    if (!t.id) played.push(t.code)
    game.record(m, t.key, t.id ? 7500 - t.id * 5 : playerScore, now)
  }
  return played
}

test('Full event files every list, uses a strict 30 minute window, reverses ranks, and resets totals', () => {
  for (const [event, { preset }] of Object.entries(events)) {
    const reversed = [...preset].reverse()
    const m = game.createCompetition(event, 'full', { final: reversed }, 52)
    assert.deepEqual(stage(m, 8000), preset)
    assert.equal(game.status(m), 'qualified')
    const semi = [...preset.slice(1), preset[0]]
    assert.throws(() => game.changeList(m, preset.slice(1), 250))
    game.changeList(m, semi, 250 + 1800 * 1000)
    assert.throws(() => game.changeList(m, preset, 250 + 1801 * 1000))
    game.nextStage(m)
    assert.equal(m.order.length, 18)
    assert.equal(m.order.at(-1), 0)
    assert.ok(game.table(m).every((r) => r.total === 0))
    assert.deepEqual(stage(m, 9000), semi)
    game.nextStage(m)
    assert.equal(m.order.length, 12)
    assert.deepEqual(stage(m, 7000), reversed)
    assert.equal(game.status(m), 'finished')
    assert.equal(game.table(m).at(-1).total, 7000 * preset.length)
    assert.equal(game.table(m).at(-1).id, 0)
  }
})

test('An elimination is final unless a withdrawal puts the player back above the cut', () => {
  const m = game.createCompetition('m3', 'full', {}, 6)
  stage(m, 0)
  assert.equal(game.status(m), 'eliminated')
  assert.throws(() => game.nextStage(m))
  game.nextStage(m, [1, 2, 3, 4, 5, 6])
  assert.equal(m.order[0], 0)
})

test('The last 109C can win by 0.70 or miss by 1.20, and a tie shares gold', () => {
  for (const [score, rank] of [
    [10070, 1],
    [9880, 2],
    [10000, 1],
  ]) {
    const m = game.createCompetition('m3', 'final', {}, 10)
    m.order = m.order.filter(Boolean).concat(0)
    for (let i = 0; i < 71; i++) {
      const t = game.currentTurn(m)
      game.record(m, t.key, t.id === 1 ? 8500 : t.id ? 6600 : 8200)
    }
    assert.equal(game.currentTurn(m).code, '109C')
    assert.equal(game.gap(m, 1), -10000)
    game.record(m, game.currentTurn(m).key, score)
    const rows = game.table(m)
    assert.equal(rows.find((r) => r.id === 0).rank, rank)
    assert.equal(rows[1].rank, score === 10000 ? 1 : 2)
  }
})

test('Only compatible, complete checkpoints resume, including a pending referee restart', async () => {
  const m = game.createCompetition('w10', 'full', {}, 18)
  let t
  while ((t = game.currentTurn(m)).id || t.code !== '6243D') game.record(m, t.key, 7200)
  const { command, advance } = await import('../src/game/replay.js')
  const first = game.playerDive(m)
  command(first, 'left')
  advance(first, 2, true)
  assert.ok(first.state.result.restart)
  game.finishPlayer(m, t.key, first)
  const storage = new Map()
  const disk = { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) }
  assert.equal(game.saveCompetition(m, disk), true)
  assert.deepEqual(game.restoreCompetition(disk), m)
  const restored = game.restoreCompetition(disk)
  const second = game.playerDive(restored)
  assert.equal(second.state.attempt, 2)
  assert.equal(second.previous.state.tick, first.state.tick)
  command(second, 'left')
  advance(second, 2, true)
  game.finishPlayer(restored, t.key, second)
  assert.equal(restored.scores.at(-1), 0)
  assert.equal(restored.restart, null)
  assert.throws(() => game.finishPlayer(restored, t.key, second))
  assert.equal(game.saveCompetition(m, {}), false)
  assert.equal(game.restoreCompetition({}), null)
  for (const bad of [
    '{',
    JSON.stringify({ ...m, version: -1 }),
    JSON.stringify({ ...m, order: [1] }),
    JSON.stringify({ ...m, scores: [null] }),
  ])
    assert.equal(game.restoreCompetition({ getItem: () => bad }), null)
})

test('A warning allows a whole minute before the turn is recorded as failed', () => {
  const m = game.createCompetition('w3', 'final', {}, 1234)
  while (game.currentTurn(m).id) game.record(m, game.currentTurn(m).key, 6100)
  const t = game.currentTurn(m)
  const run = game.playerDive(m)
  assert.equal(game.checkDelay(run, game.warningAfter + 59999), false)
  assert.equal(game.checkDelay(run, game.warningAfter + 60000), true)
  assert.equal(run.state.result.findings[0].article, '8.5.5')
  game.finishPlayer(m, t.key, run)
  assert.equal(m.scores.at(-1), 0)
})
