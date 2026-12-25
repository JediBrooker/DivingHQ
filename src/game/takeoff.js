// Side elevation before toe-off, in metres from the unloaded lip, y down.
// Each leg stores thigh direction, knee flexion, and foot direction.
import { smooth, footwork, clamp, driveQuality, releasePose, pivot } from './physics.js'
import { hip, link, handSupport } from './pose.js'
import { curve, pressFraction, plantAngles } from './support.js'

const mix = (a, b, u) => a + (b - a) * u
export const platformRunLength = 4.48
const flat = 1.49
const acos = (x) => Math.acos(Math.max(-1, Math.min(x, 1)))

// Solve back from a planted ankle so that the foot stays still as the
// pelvis passes over it. The other leg can swing freely at the same time.
function legTo(dx, dy, foot) {
  const a = 0.445,
    b = 0.427
  const d = Math.hypot(dx, dy)
  const thigh = Math.atan2(dx, dy) + acos((a * a + d * d - b * b) / (2 * a * d))
  return [thigh, -acos((d * d - a * a - b * b) / (2 * a * b)), foot]
}

// Same cubic flex profile as the drawn board, with zero slope at the roller.
function flexAt(board, u) {
  return board * u * u * (1.41 - 0.41 * u)
}

function slope(board, u, span) {
  return Math.atan((board * u * (2.82 - 1.23 * u)) / span)
}

// During heel strike and push-off the ankle arcs around a fixed point
// on the sole. Only an unloaded foot changes its place on the board.
function ankle(mark, roll = 0, clearance = 0) {
  const pivot = roll > 0 ? -0.035 : 0.142
  const c = Math.cos(roll),
    s = Math.sin(roll)
  return [mark + pivot * (1 - c) - 0.05 * s, 0.05 * c - pivot * s + clearance, Math.PI / 2 + roll]
}

function stride(t, marks, side) {
  let x = marks[0].x
  for (const mark of marks.slice(1)) {
    if (mark.side !== side) continue
    const { lift, land, running } = mark
    const push = running ? 1.12 : lift < 20 ? 0.25 : 0.86
    const strike = running ? 0.1 : 0.19
    const rollTicks = Math.min(lift, running ? 11 : 16)
    if (t < lift) return ankle(x, -push * smooth(1 + (t - lift) / rollTicks))
    if (t < land) {
      const u = (t - lift) / (land - lift)
      const roll = curve(u, [
        [0, -push],
        [0.16, -push - 0.08],
        [0.65, running ? -0.34 : 0.04],
        [0.87, running ? 0.13 : 0.24],
        [1, strike],
      ])
      const wave = Math.sin(Math.PI * u)
      const liftHeight = running ? (0.18 - 0.044 * u) * wave ** 0.84 : 0.036 * wave
      const travel = running ? u - 0.36 * u * (1 - u) : u
      return ankle(mix(x, mark.x, smooth(travel)), roll, liftHeight)
    }
    if (t < land + 10) return ankle(mark.x, strike * (1 - smooth((t - land) / 10)))
    x = mark.x
  }
  return ankle(x)
}

function grounded(x, height, feet, standing = 0) {
  // Stand tall at rest, then soften the knees as the first foot rolls.
  const reach = mix(0.87, 0.8715, standing)
  height = mix(height, 0.9215, standing)
  // Keep even the longer leg reachable through double support.
  for (const [mark, h] of feet)
    height = Math.min(height, h + Math.sqrt(Math.max(0, reach ** 2 - (mark - x) ** 2)))
  return { x, y: -height, legs: feet.map(([mark, h, a]) => legTo(mark - x, height - h, a)) }
}

function walk(t, marks, end) {
  const last = marks.at(-1)
  const hips = marks.map(({ land, x }, i) => [land, i ? mix(marks[i - 1].x, x, 0.52) : x])
  hips.push([end, last.x + 0.12])
  const x = curve(t, hips)
  const levels = [[0, 0.917]]
  for (const { land } of marks.slice(1)) levels.push([land - 17, 0.915], [land + 4, 0.848])
  levels.push([end, 0.992])
  const height = curve(t, levels)
  const feet = [stride(t, marks, 0), stride(t, marks, 1)]
  // The stepping foot rolls off the toes, the other heel folds under
  // the pelvis before the feet meet in the preliminary springboard hop.
  const push = smooth((t - end + 22) / 22)
  if (t >= end - 22) feet[last.side] = ankle(last.x, -1.16 * push)
  const free = 1 - last.side
  const roll = smooth((t - last.land + 8) / 19)
  if (roll > 0) {
    const from = ankle(marks.at(-2).x, -1.05 * roll)
    const target = ankle(x - 0.1, -1.18, 0.13)
    const u = smooth((t - last.land - 11) / (end - last.land - 11))
    feet[free] = from.map((v, i) => mix(v, target[i], u))
  }
  return grounded(x, height, feet, 1 - smooth(t / marks[1].lift))
}

// The reference starts with two low steps. A short hop brings both feet
// together, then a longer bound transfers the load onto the hurdle leg.
function springSteps(t, length, span, board) {
  const start = -length
  const marks = [
    { x: start, land: 0 },
    { x: start + 0.56, side: 0, lift: 14, land: 60 },
    { x: start + 1.27, side: 1, lift: 78, land: 124 },
  ]
  const gather = -1.45
  const plant = -0.68
  if (t < 154) return walk(t, marks, 154)
  // While airborne the feet are independent of the oscillating surface.
  if (t > 226 && t < 279) board = 0
  const flex = (mark) => {
    const u = clamp(1 + mark / span)
    return flexAt(board, u)
  }
  const together = (time) => {
    const x = curve(time, [
      [154, marks[2].x + 0.12],
      [186, gather - 0.14],
      [206, gather - 0.02],
      [226, gather + 0.12],
      [279, plant - 0.15],
    ])
    const roll = curve(time, [
      [186, -0.45],
      [197, 0],
      [206, 0],
      [226, -1.24],
    ])
    const foot = ankle(gather, roll)
    const h = curve(time, [
      [186, 0.923],
      [202, 0.786],
      [226, 1.005],
    ])
    const pose = grounded(x, h, [foot, foot])
    const pitch = slope(board, clamp(1 + gather / span), span)
    pose.legs.forEach((leg) => (leg[2] += pitch))
    pose.y -= flex(gather)
    return pose
  }
  if (t < 186) return hop(walk(154, marks, 154), together(186), (t - 154) / 32, 0.11)
  if (t <= 226) return together(t)
  const support = (time) => {
    const x = curve(time, [
      [226, gather + 0.12],
      [279, plant - 0.15],
      [305, plant + 0.005],
      [339, plant + 0.14],
    ])
    const h = curve(time, [
      [279, 0.9],
      [300, 0.78],
      [339, 1.011],
    ])
    const heel = smooth((time - 311) / 28)
    const pitch = slope(board, clamp(1 + plant / span), span)
    const pose = grounded(x, h, [ankle(plant, -1.36 * heel)])
    pose.legs[0][2] += pitch * (1 - heel)
    pose.y -= flex(plant)
    pose.legs.push([
      curve(time, [
        [279, 0.18],
        [299, 0.22],
        [339, 1.08],
      ]),
      curve(time, [
        [279, -1.45],
        [294, -1.67],
        [339, -1.38],
      ]),
      curve(time, [
        [279, 0.12],
        [299, 0.28],
        [339, 0.19],
      ]),
    ])
    return pose
  }
  if (t < 279) return hop(together(226), support(279), (t - 226) / 53, 0.32)
  return support(t)
}

function hop(from, to, u, lift, mid = [0.045, -0.09, 0.2]) {
  const legs = from.legs.map((leg, i) =>
    leg.map((a, j) => {
      return u < 0.46
        ? mix(a, mid[j], smooth(u / 0.46))
        : mix(mid[j], to.legs[i][j], smooth((u - 0.46) / 0.54))
    }),
  )
  return { x: mix(from.x, to.x, u), y: mix(from.y, to.y, u) - 4 * lift * u * (1 - u), legs }
}

function springApproach(s, length, span) {
  const t = s.tick
  const pose = springSteps(t, length, span, s.board)
  const lean = curve(t, [
    [0, 0.04],
    [30, 0.105],
    [87, 0.07],
    [126, 0.11],
    [154, 0.035],
    [186, 0.23],
    [202, 0.29],
    [226, 0.19],
    [252, 0.165],
    [279, 0.3],
    [309, 0.06],
    [339, 0.025],
  ])
  const swing = curve(t, [
    [0, 0],
    [64, 0.29],
    [127, -0.25],
    [150, 0.07],
    [186, 0],
    [220, -0.09],
    [252, -0.22],
    [280, -0.14],
    [330, 0],
  ])
  const arm = curve(t, [
    [0, 0.03],
    [53, -0.16],
    [99, -0.26],
    [125, -0.16],
    [154, 0.54],
    [186, 0.25],
    [205, -0.31],
    [235, -1.37],
    [260, -1.47],
    [279, -0.97],
    [307, 0.38],
    [339, 2.69],
  ])
  const bend = curve(t, [
    [0, 0.06],
    [52, 0.19],
    [134, 0.21],
    [178, 0.12],
    [227, 0.035],
    [279, 0.07],
    [312, 0.3],
    [339, 0.08],
  ])
  return { ...pose, lean, arms: [arm - swing, arm + swing], bend }
}

// Platform run to a one-foot spring. Strides lengthen as the intervals
// between contacts shorten. The last two toe-offs precede the opposite
// foot landing, unlike the double support at the start of the walk.
const runMarks = [
  { land: 0, x: -platformRunLength },
  { side: 1, lift: 11, land: 54, x: -3.88 },
  { side: 0, lift: 65, land: 105, x: -3.12 },
  { side: 1, lift: 108, land: 150, x: -2.22, running: true },
  { side: 0, lift: 143, land: 188, x: -1.22, running: true },
]

function platformRun(t, earlySet) {
  const { walkTicks, hurdle } = footwork(10)
  const x = curve(t, [
    [0, -platformRunLength],
    [54, -4.18],
    [105, -3.51],
    [150, -2.62],
    [188, -1.64],
    [walkTicks, -1.065],
    [walkTicks + hurdle, -0.26],
  ])
  const h = curve(t, [
    [0, 0.917],
    [36, 0.91],
    [59, 0.845],
    [82, 0.917],
    [109, 0.815],
    [127, 0.902],
    [139, 0.899],
    [151, 0.814],
    [156, 0.8],
    [170, 0.905],
    [176, 0.899],
    [188, 0.801],
    [193, 0.791],
    [walkTicks, 1.013],
  ])
  const support =
    t < 197 ? stride(t, runMarks, 0) : ankle(runMarks.at(-1).x, -1.36 * smooth((t - 197) / (walkTicks - 197)))
  let free = stride(t, runMarks, 1)
  if (t >= 170) {
    // The trailing heel lifts under the hips as the free knee drives.
    const toe = ankle(runMarks[3].x, -1.12 * smooth((t - 170) / 11))
    const u = smooth((t - 180) / 29)
    const target = [x + 0.322, h - 0.473, 0.16]
    free = toe.map((v, i) => mix(v, target[i], u))
  }
  const pose = grounded(x, h, [support, free], 1 - smooth(t / runMarks[1].lift))
  const lean = curve(t, [
    [0, 0.04],
    [48, 0.15],
    [101, 0.09],
    [132, 0.14],
    [159, 0.065],
    [189, -0.09],
    [walkTicks, 0.01],
  ])
  // The hands swing together in front of the chest, then pass the hips
  // and open out to the sides. Project that lateral arc into the side view.
  const swing = curve(t, [
    [0, 0],
    [50, 0.32],
    [78, -0.23],
    [104, 0],
  ])
  const arm =
    2 * Math.PI +
    curve(t, [
      [0, 0.03],
      [48, -0.14],
      [76, 0.25],
      [105, -0.79],
      [130, 0.33],
      [146, 1.32],
      [164, 0.98],
      [182, -0.18],
      [191, -0.9],
      [200, -2.17],
      [walkTicks, -3.24],
    ])
  // On the four-and-a-half the arms are already high on the last stride.
  const high = earlySet ? smooth((t - 152) / 38) : 0
  const armProjection = 1 - (1 - high) * 0.63 * Math.sin(Math.PI * clamp((t - 182) / 28)) ** 2
  const bend = curve(t, [
    [0, 0.06],
    [58, 0.26],
    [108, 0.08],
    [134, 0.38],
    [150, 1.52],
    [166, 0.63],
    [184, 0.04],
    [walkTicks, 0],
  ])
  const set = mix(arm, 2 * Math.PI + 3.04, high)
  return { ...pose, lean, arms: [set + swing, set - swing], armProjection, bend: bend * (1 - high) }
}

function press(s, u, span) {
  // Solve from the planted toes through the ankle and knee. The same
  // angles also initialise the airborne skeleton on the release tick.
  const age = (u - 1) * s.plan.contact
  const plant = plantAngles(s, age)
  if (plant) {
    const { lean, thigh, kneeFlex, arm, heel, bend } = plant
    // A diver facing the deck stands slightly inboard of the tip.
    const x = pivot(s)
    const position = 1 + x / span
    const surface = flexAt(s.board, position)
    const pointed = thigh - kneeFlex + 0.08 + (s.profile.ankleFlex ?? 0)
    const foot = mix(flat + s.facing * slope(s.board, position, span), pointed, heel)
    const leg = [thigh, -kneeFlex, foot]
    const toe = link(link(link(hip, thigh, 0.445), thigh - kneeFlex, 0.427), foot, 0.142)
    return {
      x: x - s.facing * toe[0],
      extension: 1 - smooth(1 + age / 10),
      y: -surface - toe[1] - 0.01 - 0.035 * (1 - heel),
      lean,
      legs: [leg, leg],
      arms: [arm, arm],
      bend,
    }
  }
  const set = releasePose({ ...s, quality: driveQuality(s) }, s.tick - s.launchTick)
  const spring = s.height === 3
  const rise = spring ? smooth((u - 0.57) / 0.43) : smooth((u - 0.38) / 0.62)
  const load = Math.sin(Math.PI * u) * (1 - rise)
  // On the platform the feet land in front of the hips. Carry the hips
  // forwards through the plant instead of stopping at the edge.
  const pitch = mix(spring ? 0 : -0.14, set.angle - 1.39 * set.fold, spring ? rise : u)
  const bend = (spring ? 0.025 : 0.1) * (1 - rise) + (spring ? 0.59 : 0.36) * load
  const a = bend - pitch
  const land = spring ? smooth(u / 0.3) : 1
  const foot = mix(mix(0.51, flat + slope(s.board, 1, span), land), 0.08 - pitch, rise)
  const leg = [a, -2 * bend, foot]
  const toes = link(link(link(hip, a, 0.445), a - 2 * bend, 0.427), foot, 0.142)
  // Arrive at vertical on the rebound. As the hands come forward, the
  // torso hinges while the toes still press against the tip.
  const up = spring ? 0.68 : 0.38
  const lift = spring ? smooth((u - 0.4) / (up - 0.4)) : smooth(u / up)
  const lean = mix(spring ? 0.06 + 0.53 * load : 0.17 + 0.14 * load, set.angle + 1.37 * set.fold, lift)
  const start = spring ? 3.35 : 3.42
  const arm = mix(start, (spring ? 2 * Math.PI : 0) + 0.12 + set.armSet - lean, smooth(u / up))
  return {
    x: -toes[0],
    y: -s.board - toes[1] - 0.01 - (spring ? 0.03 : 0.04) * land * (1 - rise),
    lean,
    legs: [leg, leg],
    arms: [arm, arm],
    bend: spring ? 0.55 * Math.sin(Math.PI * smooth((u - 0.27) / 0.39)) : 0,
  }
}

export function supportedArmstand(s) {
  const pose = { ...s, ...releasePose(s, s.tick - s.launchTick) }
  // Raise the joined legs through horizontal. Counter the lift at the
  // shoulder, with flat fingers fixed to the lip until the push begins.
  const up = smooth(pressFraction(s))
  const legs = 3.26 * (1 - up)
  const trunk = (0.38 - 0.85 * (1 - smooth(up / 0.44))) * (1 - up)
  const arm = 0.509571 * (1 - smooth(pressFraction(s) / 0.37))
  pose.fold += (legs + trunk) / (2.76 * (s.profile?.foldRange ?? 1))
  pose.angle += trunk - (1.37 * (legs + trunk)) / 2.76 - (1 - up) * s.sway
  pose.scoop += arm - trunk
  pose.handRoll += arm + (up - 1) * s.sway
  const contact = handSupport(pose)
  pose.x = pivot(s) - contact.x
  pose.y = s.height + contact.depth
  return pose
}

export function approachPose(s, length, span = 2.56) {
  if (s.armstand) {
    const supported = supportedArmstand(s)
    return { x: supported.x, y: s.height - supported.y, lean: 0, supported }
  }
  const spring = s.height === 3
  const remaining = s.launchTick - s.tick
  const { contact, hurdle, walkTicks } = s.plan
  if (remaining <= contact) return press(s, 1 - remaining / contact, span)
  const u = (s.tick - walkTicks) / hurdle
  if (!spring) {
    const high = s.code === '109C'
    if (s.tick < walkTicks) return platformRun(s.tick, high)
    // The lead knee has already peaked on the supporting leg. Close the
    // legs early, then travel long with the hands high into the plant.
    const from = platformRun(walkTicks, high)
    const to = press(s, 0, span)
    const mid = high ? [0.65, -1.04, 1.0] : [0.2, -0.2, 0.36]
    const pose = hop(from, to, u, 0.224, mid)
    // The free thigh stays level briefly after the supporting toes leave.
    // Gather under the hips on the way to the apex.
    const gather = smooth((u - 0.1) / 0.36)
    if (u < 0.46) {
      pose.legs[1] = from.legs[1].map((a, j) => mix(a, mid[j], gather))
    }
    const arm = mix(
      mix(from.arms[0] - (high ? 2 * Math.PI : 0), 3.11, smooth(u / 0.45)),
      to.arms[0],
      smooth((u - 0.55) / 0.45),
    )
    return { ...pose, lean: mix(from.lean, to.lean, u), arms: [arm, arm], bend: 0 }
  }
  if (s.tick < walkTicks) return springApproach(s, length, span)
  const from = springApproach({ ...s, tick: walkTicks, board: 0 }, length, span)
  const to = press({ ...s, board: 0.14 }, 0, span)
  const high = smooth(u / 0.12)
  const together = smooth((u - 0.11) / 0.35)
  const legs = from.legs.map((leg, i) =>
    leg.map((angle, j) => {
      const apex = i === 0 ? [0.02, -0.19, 0.06] : [1.55, -1.68, 0.05]
      return mix(mix(angle, apex[j], high), to.legs[i][j], together)
    }),
  )
  const arm = mix(mix(from.arms[0], 3.12, smooth(u / 0.2)), to.arms[0], smooth((u - 0.4) / 0.6))
  return {
    x: mix(from.x, to.x, u),
    y: mix(from.y, to.y, u) - 4 * 0.7 * u * (1 - u),
    lean: mix(from.lean, to.lean, u),
    legs,
    arms: [arm, arm],
    bend: from.bend * (1 - high),
  }
}
