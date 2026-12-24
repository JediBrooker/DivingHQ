import { lookupDive } from './catalogue.js'

// Paris 2024 individual finals. See the game design for round sources.
export const events = {
  w3: { height: 3, preset: ['405B', '205B', '305B', '107B', '5152B'] },
  m3: { height: 3, preset: ['5154B', '5353B', '207C', '307C', '407B', '109C'] },
  w10: { height: 10, preset: ['107B', '407C', '6243D', '207C', '5253B'] },
  m10: { height: 10, preset: ['307C', '407C', '207B', '6245D', '109C', '5255B'] },
}

// Part Four, Arts 5.1 and 5.2. Uniqueness is by Number, excluding position.
export function validateList(id, codes) {
  const { height } = events[id]
  const count = id.startsWith('m') ? 6 : 5
  const groups = height === 3 ? [1, 2, 3, 4, 5] : [1, 2, 3, 4, 5, 6]
  const rows = codes.map((code) => lookupDive(height, code))
  const unavailable = [],
    duplicates = []
  let tenths = 0
  rows.forEach((dive, i) => {
    if (!dive) return unavailable.push(i)
    if (rows.some((other, j) => j !== i && other?.number === dive.number)) duplicates.push(i)
    tenths += Math.round(dive.dd * 10)
  })
  const missing = groups.filter((group) => !rows.some((row) => row?.group === group))
  // Women can omit any one platform group.
  const groupShortfall = Math.max(0, missing.length - (id === 'w10' ? 1 : 0))
  const valid = codes.length === count && !duplicates.length && !unavailable.length && !groupShortfall
  return { valid, missing, groupShortfall, duplicates, unavailable, dd: tenths / 10 }
}
