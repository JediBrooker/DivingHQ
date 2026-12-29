const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
test('26 approved apparatus and position combinations agree with the dive directory', async () => {
  const { catalogue, lookupDive } = await import('../src/game/catalogue.js')
  const directory = readFileSync(require.resolve('../init.sql'), 'utf8')
  assert.equal(catalogue.length, 26)
  for (const row of catalogue) {
    const { height, number, position, code, dd, description } = row
    assert.equal(lookupDive(height, code), row)
    assert.ok(
      directory.includes(
        "('" +
          number +
          "', " +
          height +
          ".0, '" +
          position +
          "', " +
          dd.toFixed(1) +
          ", '" +
          description +
          "')",
      ),
      code,
    )
  }
  assert.equal(lookupDive(3, '107B').dd, 3.1)
  assert.equal(lookupDive(10, '107B').dd, 3)
  assert.equal(lookupDive(3, '109C').dd, 3.8)
  assert.equal(lookupDive(10, '109C').dd, 3.7)
  assert.deepEqual(
    [lookupDive(10, '6245D').group, lookupDive(10, '6245D').direction, lookupDive(10, '6245D').halfTwists],
    [6, 2, 5],
  )
  assert.equal(lookupDive(10, '6245D').headFirst, true)
  assert.equal(lookupDive(3, '5353B').halfSomersaults, 5)
  for (const [height, code, direction, dd] of [[3, '5337D', 3, 3.5], [10, '5237D', 2, 3.3]]) {
    const d = lookupDive(height, code)
    assert.deepEqual([d.direction, d.halfSomersaults, d.halfTwists, d.position, d.dd], [direction, 3, 7, 'D', dd])
    assert.equal(lookupDive(height === 3 ? 10 : 3, code), undefined)
  }
  assert.equal(lookupDive(3, '6245D'), undefined)
  assert.equal(lookupDive(10, '107A'), undefined)
  assert.equal(lookupDive(1, '107B'), undefined)
})
