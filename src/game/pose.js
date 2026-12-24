// Local axes in metres, with the hip at the origin and positive y down.
// Limb angles start at the downward vertical. The canvas and the simulation
// use these same joints so first contact agrees with the replay.
export const hip = [0, 0]
export function link([x, y], angle, length) {
  return [x + Math.sin(angle) * length, y + Math.cos(angle) * length]
}

// Paired limbs in the sagittal plane. Each entry specifies endpoints,
// fraction of body mass, centre along the link, and radius of gyration
// relative to its length. Approximate game proportions, not athlete data.
// See Heck et al., Splashing physics of springboard diving, §§2.4, 4–5.
const segments = [
  ['hip', 'shoulder', 0.43, 0.52, 0.39],
  ['shoulder', 'head', 0.08, 0.95, 0.62],
  ['shoulder', 'elbow', 0.06, 0.45, 0.34],
  ['elbow', 'wrist', 0.032, 0.43, 0.3],
  ['wrist', 'fingers', 0.012, 0.5, 0.32],
  ['hip', 'knee', 0.244, 0.425, 0.28],
  ['knee', 'ankle', 0.112, 0.435, 0.29],
  ['ankle', 'toes', 0.03, 0.44, 0.32],
]

export function flightPose(s) {
  const lean = s.fold * 1.37
  const legAngle = s.fold * 1.39
  const shoulder = link(hip, Math.PI - lean, 0.54)
  const neck = 0.23 * s.grip
  const head = link(shoulder, Math.PI - lean - neck, 0.148)
  const knee = link(hip, legAngle, 0.445)
  const ankle = link(knee, legAngle, 0.427)
  const toes = link(ankle, legAngle + 0.08, 0.142)
  const shoulderAngle = 0.12 + s.armSet + s.grip * 0.365 + (s.sweep ?? 0)
  const upperAngle = (1 - s.reach) * shoulderAngle + s.reach * Math.PI - lean - (s.scoop ?? 0)
  const elbow = link(shoulder, upperAngle, 0.285)
  const forearm = upperAngle + s.grip * 2.035
  const wrist = link(elbow, forearm, 0.248)
  const handAngle = forearm + s.grip * 0.77
  const palm = link(wrist, handAngle, 0.06)
  const fingers = link(palm, handAngle - (s.reach * Math.PI) / 2, 0.08)
  const pose = {
    lean,
    neck,
    legAngle,
    handAngle,
    hip,
    shoulder,
    head,
    knee,
    ankle,
    toes,
    elbow,
    wrist,
    palm,
    fingers,
  }
  const centre = [0, 0]
  const links = segments.map(([from, to, mass, fraction, radius]) => {
    const [x0, y0] = pose[from]
    const dx = pose[to][0] - x0,
      dy = pose[to][1] - y0
    const x = x0 + dx * fraction,
      y = y0 + dy * fraction
    centre[0] += x * mass
    centre[1] += y * mass
    return { x, y, dx, dy, mass, local: mass * radius ** 2 * (dx ** 2 + dy ** 2) }
  })
  let inertia = 0
  for (const link of links) {
    link.x -= centre[0]
    link.y -= centre[1]
    inertia += link.local + link.mass * (link.x ** 2 + link.y ** 2)
  }
  return { ...pose, centre, links, inertia }
}

// L dt = I dθ + angular displacement of the limbs relative to the body.
// Include both translation about the common centre and each link's spin.
// Thus lifting the arms produces a reaction in the remaining body even
// with zero net angular momentum. All inertias are per unit body mass.
export function rotationStep(before, after, momentumTimesStep) {
  let internal = 0
  for (let i = 0; i < before.links.length; i++) {
    const a = before.links[i],
      b = after.links[i]
    const turn = Math.atan2(a.dx * b.dy - a.dy * b.dx, a.dx * b.dx + a.dy * b.dy)
    internal += a.mass * (a.x * b.y - a.y * b.x) + 0.5 * (a.local + b.local) * turn
  }
  return (momentumTimesStep - internal) / (0.5 * (before.inertia + after.inertia))
}

const radii = {
  hip: 0.115,
  head: 0.145,
  shoulder: 0.07,
  elbow: 0.045,
  wrist: 0.035,
  palm: 0.015,
  fingers: 0.016,
  knee: 0.06,
  ankle: 0.04,
  toes: 0.01,
}
export function waterContact(s) {
  const pose = flightPose(s)
  const cos = Math.cos(s.angle)
  const sin = Math.sin(s.angle)
  let depth = -Infinity,
    top = Infinity,
    x,
    part
  for (const joint in radii) {
    const dx = pose[joint][0] - pose.centre[0]
    const dy = pose[joint][1] - pose.centre[1]
    const submersion = sin * dx + cos * dy + radii[joint] - s.y
    top = Math.min(top, submersion - 2 * radii[joint])
    if (submersion > depth) {
      depth = submersion
      x = s.x + cos * dx - sin * dy
      part = joint
    }
  }
  const immersion = Math.max(0, Math.min(1, depth / (depth - top)))
  return { depth, x, part, immersion }
}
