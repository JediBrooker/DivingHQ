const { test } = require('node:test')
const assert = require('node:assert/strict')

test('Paris final lists in round order are legal, with height-specific DD', async () => {
  const { events, validateList } = await import('../src/game/lists.js')
  for (const [id, sum] of Object.entries({ w3: 15.1, m3: 21.3, w10: 15.9, m10: 21.1 })) {
    const codes = events[id].preset
    assert.equal(validateList(id, codes).valid, true)
    assert.equal(validateList(id, codes).dd, sum)
    assert.equal(validateList(id, codes.slice(1)).valid, false)
  }
})

test('Group rules, duplicate numbers and unsupported game dives are distinct', async () => {
  const { events, validateList } = await import('../src/game/lists.js')
  const list = [...events.m3.preset]
  list[0] = '107B' // repeat forward instead of twisting
  assert.equal(validateList('m3', list).valid, true)
  list[0] = '407C' // already has 407B
  assert.deepEqual(validateList('m3', list).duplicates, [0, 4])
  list[0] = '6245D'
  assert.deepEqual(validateList('m3', list).unavailable, [0])
  const women = [...events.w10.preset]
  women[2] = '307C'
  assert.equal(validateList('w10', women).valid, true)
  women[2] = '109C'
  assert.equal(validateList('w10', women).valid, false)
  const men = [...events.m10.preset]
  men[3] = '107B'
  assert.deepEqual(validateList('m10', men).missing, [6])
  assert.equal(validateList('m10', men).valid, false)
})
