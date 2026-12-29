// Curated game subset of WA Part Four (Feb 2026), Appendices 9 and 11.
// A null means outside this prototype's selection at this height.
const entries = [
  // code, 3 m, 10 m, directory action (position added by diveDescription)
  ['107B', 3.1, 3.0, 'Forward 3½ Somersaults'],
  ['109C', 3.8, 3.7, 'Forward 4½ Somersaults'],
  ['205B', 3.0, null, 'Back 2½ Somersaults'],
  ['207B', null, 3.6, 'Back 3½ Somersaults'],
  ['207C', 3.6, 3.3, 'Back 3½ Somersaults'],
  ['305B', 3.0, null, 'Reverse 2½ Somersaults'],
  ['305C', null, 2.8, 'Reverse 2½ Somersaults'],
  ['307C', 3.5, 3.4, 'Reverse 3½ Somersaults'],
  ['405B', 3.0, null, 'Inward 2½ Somersaults'],
  ['407B', 3.7, null, 'Inward 3½ Somersaults'],
  ['407C', 3.4, 3.2, 'Inward 3½ Somersaults'],
  ['5152B', 3.0, null, 'Forward 2½ Somersaults 1 Twist'],
  ['5154B', 3.4, null, 'Forward 2½ Somersaults 2 Twists'],
  ['5156B', 3.9, null, 'Forward 2½ Somersaults 3 Twists'],
  ['5237D', null, 3.3, 'Back 1½ Somersaults 3½ Twists'],
  ['5253B', null, 3.2, 'Back 2½ Somersaults 1½ Twists'],
  ['5255B', null, 3.6, 'Back 2½ Somersaults 2½ Twists'],
  ['5337D', 3.5, null, 'Reverse 1½ Somersaults 3½ Twists'],
  ['5353B', 3.3, null, 'Reverse 2½ Somersaults 1½ Twists'],
  ['6243D', null, 3.2, 'Armstand Back 2 Somersaults 1½ Twists'],
  ['6245D', null, 3.6, 'Armstand Back 2 Somersaults 2½ Twists'],
]

export const catalogue = entries.flatMap(([code, spring, platform, description]) => {
  const number = code.slice(0, -1)
  const group = Number(number[0])
  const halfSomersaults = Number(number[2])
  const dive = {
    code,
    number,
    group,
    description,
    halfSomersaults,
    position: code.at(-1),
    direction: group >= 5 ? Number(number[1]) : group,
    halfTwists: Number(number[3] || 0),
    headFirst: halfSomersaults % 2 === (group === 6 ? 0 : 1),
  }
  const rows = []
  if (spring) rows.push({ ...dive, height: 3, dd: spring })
  if (platform) rows.push({ ...dive, height: 10, dd: platform })
  return rows
})

export function lookupDive(height, code) {
  return catalogue.find((dive) => dive.height === height && dive.code === code)
}
