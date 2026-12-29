import { contactTrace, fingertipRadius } from './entry.js'
import { orientation } from './rotation.js'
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
  // The brief compression after an armstand twist is a much more open
  // shape than the sustained pike in a reverse dive.
  const hipFold = s.fold * (s.profile?.foldRange ?? 1) - (s.arch ?? 0)
  const lean = hipFold * 1.37
  const legAngle = hipFold * 1.39 + (s.thighOffset ?? 0)
  // Rounding the spine in a tuck shortens the shoulder-to-hip chord.
  const trunk = 0.54 - 0.055 * (s.tuck ?? 0)
  const shoulder = link(hip, Math.PI - lean, trunk)
  const neck = (s.profile?.chin ?? 0.23) * s.grip - (s.chinUp ?? 0)
  const head = link(shoulder, Math.PI - lean - neck, 0.148)
  const knee = link(hip, legAngle, 0.445)
  const kneeBend = -2.69 * (s.tuck ?? 0) - (s.kneeFlex ?? 0)
  const ankle = link(knee, legAngle + kneeBend, 0.427)
  const footAngle = legAngle + kneeBend + 0.08 + (s.ankleFlex ?? 0)
  const toes = link(ankle, footAngle, 0.142)
  const shoulderAngle = 0.12 + s.armSet + s.grip * 0.365 + (s.sweep ?? 0)
  const wrap = ((s.tilt || 0) / 0.26) * (1 - s.reach)
  const lift = s.drawAngle ?? (1 - s.reach) * shoulderAngle + s.reach * Math.PI
  // Hold the extra shoulder rotation through hand and head immersion.
  // Release it as the submerged shoulders start the pull.
  const overhead = (s.reachBehind ?? 0) * (1 - Math.min(1, s.scoop ?? 0))
  let upperAngle = lift + overhead - lean - (s.scoop ?? 0)
  // Hands pass the hips in the free transition. In pike they come
  // around behind the legs.
  const grasp = s.armstand || s.dive?.position === 'D' ? 0 : s.grip
  let bend = grasp * 2.035 + wrap * 2.22 + (s.elbowFlex ?? 0)
  let handBend = grasp * 0.77
  // With the wider reverse pike the elbows need less flexion to
  // put the wrists underneath the calves.
  if (s.code === '5353B') {
    upperAngle += 0.16 * s.grip
    bend -= 0.585 * s.grip
    handBend += 0.06 * s.grip
  }
  // In the wider pikes of the forward twisters the elbows straighten
  // further to reach the shins. Keep the hands in line with the calves.
  if (s.profile?.unfold) {
    const reach = s.grip * (1 - s.profile.foldRange)
    upperAngle += 1.42 * reach
    bend -= 6.6 * reach
    handBend -= 2.1 * reach
  }
  const hold = (s.tuck ?? 0) * s.grip
  // Solve the elbow back towards the hip from a grip on the shin. Release
  // the hands before straightening the knees on the way out of a tuck.
  if (s.tuck > 0) {
    const shin = legAngle + kneeBend
    // The wrist sits just above halfway so the palm centres on the shin.
    const [x, y] = link(knee, shin, 0.427 * 0.48)
    const dx = x - shoulder[0],
      dy = y - shoulder[1]
    const distance = Math.min(0.533, Math.hypot(dx, dy))
    const elbow = Math.acos(
      Math.max(-1, Math.min(1, (distance ** 2 - 0.285 ** 2 - 0.248 ** 2) / (2 * 0.285 * 0.248))),
    )
    const upper = Math.atan2(dx, dy) - Math.atan2(0.248 * Math.sin(elbow), 0.285 + 0.248 * Math.cos(elbow))
    upperAngle += hold * (upper - upperAngle)
    bend += hold * (elbow - bend)
    // The palm crosses the shin in line with the forearm. Curl the
    // fingers around the front of the leg, towards the other hand.
    handBend += hold * (-0.16 - handBend)
  }
  // The back kick-out stays in front of the chest. Only the
  // underwater pull separates the hands out to the sides.
  const lateral = s.save ? 0.91 * Math.sin(s.scoop) : 0
  const span = Math.sqrt(1 - lateral ** 2)
  const elbow = link(shoulder, upperAngle, 0.285 * span)
  const forearm = upperAngle + bend
  const wrist = link(elbow, forearm, 0.248 * span)
  const handAngle = forearm + handBend
  const palmSpan = span * Math.sqrt(0.06 ** 2 - (0.018 * hold) ** 2)
  const fingerSpan = span * 0.08 * (1 - 0.92 * hold)
  const palm = link(wrist, handAngle, palmSpan)
  // Keep the wrist in line through the chest pass. Flatten the hands
  // during the last part of the reach, as the elbows straighten.
  const flat = s.drawAngle == null ? s.reach : s.reach ** 5
  const fingerBend = (s.handRoll ?? 0) - (flat * Math.PI) / 2 - 0.35 * hold
  const fingers = link(palm, handAngle + fingerBend, fingerSpan)
  const pose = {
    hold,
    lean,
    neck,
    trunk,
    legAngle,
    kneeBend,
    footAngle,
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
  // The eight straight links approximate the rounded tuck. Include the
  // fitted residual about the common centre, fixed to the rotating frame.
  let inertia = (s.profile?.tuckInertia ?? 0) * (s.tuck ?? 0) * Math.max(0, s.fold)
  for (const link of links) {
    link.x -= centre[0]
    link.y -= centre[1]
    inertia += link.local + link.mass * (link.x ** 2 + link.y ** 2)
  }
  // Bilateral landmarks for the camera and the contact solver. During
  // twist the elbows tuck in at different heights and the arms cross.
  const sides =
    s.twistTarget || s.tuck
      ? [-1, 1].map((side) => {
          const at = (p, z) => [...p, side * z]
          const root = at(shoulder, 0.143)
          const upper = upperAngle + side * (0.1 * wrap + (s.split ?? 0))
          const end = link(root, upper, 0.285 * span)
          const lower = upper + bend + side * 0.2 * wrap
          const cross = 0.2 * wrap
          const hand = link(end, lower, span * Math.sqrt(0.248 ** 2 - cross ** 2))
          const palmAngle = lower + handBend + 0.5 * wrap
          const across = 0.84 * wrap
          const projected = Math.sqrt(1 - across ** 2)
          const knuckle = link(hand, palmAngle, palmSpan * projected)
          const tips = link(knuckle, palmAngle + fingerBend, fingerSpan * projected)
          const width = 0.14 - 0.11 * s.reach - 0.037 * (s.tuck || 0) + 0.533 * lateral
          return {
            hip: at(hip, 0.074),
            knee: at(knee, 0.053),
            ankle: at(ankle, 0.037),
            toes: at(toes, 0.037),
            shoulder: root,
            elbow: at(end, 0.146 - 0.06 * s.reach + 0.285 * lateral),
            wrist: at(hand, width - cross),
            palm: at(knuckle, width + 0.06 * lateral - cross - 0.06 * across - 0.018 * hold),
            fingers: at(tips, width + 0.14 * lateral - cross - 0.14 * across - 0.086 * hold),
          }
        })
      : null
  return { ...pose, centre, links, inertia, sides }
}

// L dt = I dθ + angular displacement of the limbs relative to the body.
// Include both translation about the common centre and each link's spin.
// Thus lifting the arms produces a reaction in the remaining body even
// with zero net angular momentum. All inertias are per unit body mass.
export function rotationStep(before, after, momentumTimesStep, projection = 1) {
  let internal = 0
  for (let i = 0; i < before.links.length; i++) {
    const a = before.links[i],
      b = after.links[i]
    const turn = Math.atan2(a.dx * b.dy - a.dy * b.dx, a.dx * b.dx + a.dy * b.dy)
    internal += a.mass * (a.x * b.y - a.y * b.x) + 0.5 * (a.local + b.local) * turn
  }
  return (momentumTimesStep - internal * projection) / (0.5 * (before.inertia + after.inertia))
}

export function waterContact(s) {
  return contactTrace(s, flightPose(s))
}

// The support point cannot switch from hand to foot when the toes touch
// down, or the whole armstand slides along the deck for a frame.
export function handSupport(s) {
  const pose = flightPose(s)
  const [x, depth] = orientation(s)(pose.fingers.map((v, i) => v - pose.centre[i]))
  return { x, depth: depth + fingertipRadius }
}
