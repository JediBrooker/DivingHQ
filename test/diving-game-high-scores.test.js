// Only the player's completed final belongs on the arcade board.
const { test, before } = require('node:test')
const assert = require('node:assert/strict')

let game, replay, scores
before(async () => {
  game = await import('../src/game/competition.js')
  replay = await import('../src/game/replay.js')
  scores = await import('../src/game/highScores.js')
})

function play(event, options = {}) {
  const m = game.createCompetition(event, 'final', {}, 42)
  let t
  while ((t = game.currentTurn(m))) {
    if (t.id) game.record(m, t.key, 8000)
    else if (t.round === options.delay) {
      const run = game.playerDive(m)
      game.checkDelay(run, 91000)
      game.finishPlayer(m, t.key, run)
    } else if (options.restart && t.code === '6243D') {
      const run = game.playerDive(m)
      replay.command(run, 'left')
      replay.advance(run, 2, true)
      game.finishPlayer(m, t.key, run)
    } else {
      game.finishPlayer(m, t.key, replay.demonstration(Number(event.slice(1)), t.code))
    }
  }
  return m
}

test('A complete final replays to the exact sum in each event after a refresh', () => {
  for (const [event, total] of Object.entries({ w3: 41520, w10: 44370, m3: 58895, m10: 60135 })) {
    const m = play(event)
    const restored = game.restoreCompetition({ getItem: () => JSON.stringify(m) })
    const entry = scores.finalEntry(restored)
    assert.equal(entry.total, total)
    assert.equal(entry.dives.length, event[0] === 'm' ? 6 : 5)
    assert.equal(scores.verifyFinal(event, entry), total)
    assert.equal(entry.field, undefined)
  }
})
test('Incomplete rounds, simulated rivals and older saves cannot make a postable final', () => {
  const m = game.createCompetition('w3', 'final')
  assert.equal(scores.finalEntry(m), null)
  while (game.currentTurn(m)) game.record(m, game.currentTurn(m).key, 8000)
  assert.equal(scores.finalEntry(m), null)
  const final = play('w3')
  final.stage = 'semi'
  assert.equal(scores.finalEntry(final), null)
  final.stage = 'final'
  delete final.finalRuns
  assert.equal(scores.finalEntry(final), null)
})
test('Replay verification counts a warning expiry and a stopped second armstand as zero', () => {
  const entry = scores.finalEntry(play('w10', { delay: 1, restart: true }))
  assert.equal(scores.verifyFinal('w10', entry), 27150)
  delete entry.dives[2].restart
  assert.equal(scores.verifyFinal('w10', entry), null)
})
test('Reject an invented total, invalid list, wrong event, stale replay or invalid inputs', () => {
  const entry = scores.finalEntry(play('w3'))
  for (const change of [
    (e) => e.total++,
    (e) => e.version--,
    (e) => e.dives.pop(),
    (e) => (e.dives[0] = e.dives[1]),
    (e) => (e.dives[0].code = '6243D'),
    (e) => (e.dives[1].inputs[0].tick = 1e9),
    (e) => (e.dives[1].inputs[0].action = 'score'),
    (e) => (e.dives[1].inputs[1].tick = -1),
    (e) => e.dives[1].inputs.reverse(),
    (e) => (e.dives[2].restart = []),
    (e) => (e.dives[0].inputs = Array(2000).fill({ tick: 0, action: 'driveUp' })),
    (e) => (e.dives[0] = null),
  ]) {
    const copy = structuredClone(entry)
    change(copy)
    assert.equal(scores.verifyFinal('w3', copy), null, String(change))
  }
  for (const event of ['w10', 'm3', 'invalid', 'constructor'])
    assert.equal(scores.verifyFinal(event, entry), null)
  assert.equal(scores.verifyFinal('w3', null), null)
})
