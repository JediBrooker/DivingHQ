// A smooth path through observed positions. Limit the tangent at each turn
// so the hips keep travelling forwards while a foot comes to rest.
export function curve(t, keys, column = 1, through = false) {
  const i = keys.findIndex(([time]) => time > t)
  if (i < 0) return keys.at(-1)[column]
  if (!i) return keys[0][column]
  function tangent(k) {
    if (!k) return 0
    const slope = (j) => (keys[j + 1][column] - keys[j][column]) / (keys[j + 1][0] - keys[j][0])
    // A moving joint carries on through toe-off. A planted foot stops.
    if (k === keys.length - 1) return through ? slope(k - 1) : 0
    const a = slope(k - 1),
      b = slope(k)
    return a * b > 0 ? (2 * a * b) / (a + b) : 0
  }
  const [t0] = keys[i - 1],
    [t1] = keys[i]
  const y0 = keys[i - 1][column],
    y1 = keys[i][column]
  const u = (t - t0) / (t1 - t0)
  return (
    y0 +
    (y1 - y0) * u * u * (3 - 2 * u) +
    (t1 - t0) * u * (1 - u) * ((1 - u) * tangent(i - 1) - u * tangent(i))
  )
}

// Joint timings and effective inertias for the measured actions.
// Times are simulation ticks, foldRange is relative to the full pike,
// impulse is per unit mass, and axial inertia is in m² per unit mass.
const forward3 = { impulse: 14.18, swing: 17, close: 24, openingSpan: 1.8 }
const forward10 = { impulse: 5.2, swing: 23, close: 29, openingSpan: 1.65 }
const reverse = {
  swingDelay: 11,
  extend: 17,
  impulse: 14.37,
  swing: 18,
  close: 25,
  openingSpan: 1.73,
  foldRange: 0.91,
  twistDelay: 14,
  split: 0.65,
  axial: 0.0108065,
}
const armstand = {
  impulse: 1.81,
  swing: 40,
  close: 24,
  openingSpan: 1.52,
  foldRange: 0.66,
  twistDelay: 18,
  split: 0.98,
  axial: 0.013579,
}

// Keep the base fixed until the last contact. The platform never deflects.
export function supportPlan(height, technique, code) {
  if ((code === '307C' || code === '305B') && height === 3)
    return { walkTicks: 339, hurdle: 106, contact: 57, throwTicks: 22 }
  if (technique.armstand) return { walkTicks: 0, hurdle: 0, contact: 260, throwTicks: 44 }
  if (code === '109C' && height === 10) return { walkTicks: 213, hurdle: 58, contact: 19, throwTicks: 14 }
  if (!technique.running) {
    // Use the lowest point of the knee press the player sees, independent
    // of the tip's earlier oscillations or its later maximum deflection.
    const plant = motionProfile(height, code).plant
    const [bottom] = plant.reduce((a, b) => (b[3] >= a[3] ? b : a))
    const contact = height === 3 ? 264 : 232
    const inward = code.startsWith('4')
    const throwTicks = height === 3 ? (inward ? 28 : 25) : inward ? 11 : 21
    return { walkTicks: 0, hurdle: 0, contact, throwTicks, dipTick: contact + bottom }
  }
  return height === 3
    ? { walkTicks: 339, contact: 71, hurdle: 92, throwTicks: 20 }
    : { walkTicks: 213, contact: 25, hurdle: 52, throwTicks: 14 }
}

// Fraction of the press from toes down to a straight line. A loss of
// balance back towards the deck during the lift can bring the feet down
// again. Motion studies can continue the recovery. The practice referee
// stops a return to the platform.
export function pressFraction(s) {
  if (s.lossTick == null) return Math.min(1, s.tick / 112)
  const elapsed = s.tick - s.lossTick
  return elapsed < 42 ? (1 - elapsed / 42) * Math.min(1, s.lossTick / 112) : Math.min(1, (elapsed - 42) / 64)
}

export function balance(s) {
  if (s.tick < 58 || s.tick >= s.launchTick - s.plan.throwTicks) return
  const recovering = s.lossTick != null && s.tick - s.lossTick < 86
  const steer = recovering ? 0 : s.steer
  s.swaySpeed += steer * 0.0014 - s.sway * 0.0035 - 0.085 * s.swaySpeed
  s.sway += s.swaySpeed
  if (s.sway > 0.24 && s.tick < 126 && s.lossTick == null) s.lossTick = s.tick
  if (!recovering && s.lossTick == null && Math.abs(s.sway) > 0.24) s.movedHandTick ??= s.tick
  if (s.lossTick != null && s.tick === s.lossTick + 42) s.feetDownTick = s.tick
  // The tip out of balance precedes the active push.
  if (s.tick <= s.launchTick + s.profile.whip[0][0])
    s.steadyTicks = pressFraction(s) === 1 && Math.abs(s.sway) < 0.045 ? s.steadyTicks + 1 : 0
  s.angle = s.origin + s.sway
}

// Approximate side elevations from the 2021 Chinese National Games, in
// radians. The clock is relative to the last supported frame at 120 Hz.
// Columns are tick, trunk from vertical, thigh from down, knee flexion,
// arm from down (unwrapped through the circle), heel lift, and elbow bend.
// Only the supported action is prescribed. After release the player
// controls the shape and the simulation integrates the somersault.
const forwardBoard = [
  [-71, 0.21, 0.35, 0.48, 3.24, 0.55, 0],
  [-58, 0.56, 0.82, 1.18, 4.64, 0.03, 0.08],
  [-48, 0.61, 0.92, 1.34, 6.08, 0, 0.22],
  [-38, 0.57, 0.76, 1.23, 7.38, 0, 0.56],
  [-29, 0.54, 0.43, 0.92, 8.42, 0, 0.36],
  [-20, 0.33, 0.05, 0.43, 9.25, 0.26, 0.04],
  [-14, 0.39, -0.11, 0.18, 9.05, 0.67, 0],
  [-9, 0.6, -0.11, 0.08, 8.54, 0.91, 0],
  [-5, 0.93, -0.08, 0.05, 7.63, 1, 0],
  [0, 1.26, -0.04, 0, 6.96, 1, 0],
]
const forwardPlatform = [
  [-19, 0.16, 0.37, 0.6, 3.35, 0, 0],
  [-12, 0.18, 0.27, 0.74, 3.12, 0, 0.04],
  [-8, 0.2, 0.22, 0.68, 2.86, 0.23, 0.03],
  [-4, 0.32, 0.08, 0.34, 2.46, 0.54, 0],
  [0, 0.51, -0.07, 0.09, 1.98, 1, 0],
]
const reverseBoard = [
  [-71, 0.28, 0.54, 0.7, 3.23, 0.49, 0],
  [-60, 0.54, 0.89, 0.99, 4.14, 0.06, 0],
  [-48, 0.78, 1.14, 1.52, 5.52, 0, 0.12],
  [-34, 0.4, 0.88, 1.22, 6.91, 0, 0.47],
  [-24, 0.22, 0.42, 0.68, 7.74, 0, 0.45],
  [-14, 0.02, 0.17, 0.32, 8.52, 0.3, 0.18],
  [-9, -0.15, 0.18, 0.33, 9.38, 0.7, 0],
  [-5, -0.41, 0.29, 0.62, 9.85, 0.92, 0],
  [0, -0.74, 0.49, 1.03, 10.14, 1, 0],
]
// Back. Keep the arms high and the knees straight while rocking. Lower
// the heels ahead of each board trough, then rise through the ankles
// while the tip is still descending. The torso follows with a small lag.
const backBoard = [
  [-264, 0.015, -0.035, 0, 3.13, 0.35, 0],
  [-225, 0.02, -0.068, 0, 3.12, 0.02, 0],
  [-208, 0.038, -0.05, 0, 3.09, 0.18, 0],
  [-186, 0.018, -0.026, 0, 3.12, 0.42, 0],
  [-170, 0, -0.04, 0, 3.15, 0.32, 0],
  [-151, 0.023, -0.07, 0, 3.12, 0.02, 0],
  [-134, 0.044, -0.05, 0, 3.09, 0.22, 0],
  [-110, 0.018, -0.018, 0, 3.12, 0.52, 0],
  [-94, 0, -0.028, 0, 3.15, 0.44, 0],
  [-83, 0.024, -0.04, 0, 3.19, 0.36, 0],
  [-69, 0.09, 0.24, 0.42, 3.33, 0.26, 0.06],
  [-46, 0.39, 0.95, 1.48, 4.97, 0.04, 0.24],
  [-33, 0.44, 1.08, 1.69, 6.05, 0.02, 0.47],
  [-22, 0.24, 0.61, 1.05, 7.49, 0.07, 0.43],
  [-11, 0.01, 0.14, 0.34, 8.99, 0.46, 0.16],
  [-5, -0.14, 0.08, 0.19, 9.47, 0.82, 0.08],
  [0, -0.31, 0.13, 0.16, 9.66, 1, 0.08],
]
const backPlatform = [
  [-232, 0.01, 0.02, 0.03, 0.06, 0, 0],
  [-168, 0.01, 0.03, 0.05, 1.54, 0.12, 0],
  [-113, 0, 0, 0.02, 3.13, 0.61, 0],
  [-82, -0.02, 0, 0, 3.18, 0.64, 0],
  [-62, 0.18, 0.12, 0.23, 3.79, 0.29, 0.06],
  [-38, 0.52, 0.59, 0.94, 4.83, 0, 0.09],
  [-22, 0.68, 1.03, 1.68, 5.75, 0, 0.21],
  [-16, 0.54, 1.08, 1.78, 6.49, 0.04, 0.39],
  [-9, 0.21, 0.87, 1.61, 7.86, 0.19, 0.53],
  [-4, -0.11, 0.72, 1.44, 8.7, 0.4, 0.54],
  [-2, -0.27, 0.65, 1.2, 8.98, 0.72, 0.5],
  [0, -0.43, 0.53, 0.88, 9.24, 1, 0.44],
]

// Reverse. Two-foot catch after the hurdle on 3 m, standing backswing
// and a deeper, quicker counter-movement on the rigid platform.
const reverseTuckBoard = [
  [-57, 0.2, 0.36, 0.54, 3.19, 0.51, 0],
  [-48, 0.48, 0.76, 1.03, 4.12, 0.04, 0.08],
  [-37, 0.66, 1.04, 1.42, 5.49, 0, 0.17],
  [-28, 0.46, 1.05, 1.26, 6.77, 0, 0.47],
  [-20, 0.24, 0.69, 0.84, 7.68, 0.06, 0.52],
  [-12, 0.05, 0.43, 0.46, 8.59, 0.39, 0.35],
  [-5, -0.2, 0.33, 0.39, 9.17, 0.78, 0.22],
  [0, -0.43, 0.33, 0.55, 9.5, 1, 0.18],
]
const reverseTuckPlatform = [
  [-232, 0.01, 0.03, 0.06, 0.06, 0, 0.03],
  [-154, 0.01, 0.04, 0.06, 0.19, 0, 0.04],
  [-87, -0.02, 0.01, 0, 0.32, 0.49, 0],
  [-58, 0.12, 0.19, 0.29, -0.55, 0.25, 0],
  [-42, 0.56, 0.74, 1.18, -1.56, 0.04, 0.04],
  [-32, 0.85, 1.09, 1.82, -1.96, 0, 0.1],
  [-22, 0.74, 1.06, 1.77, -1.13, 0.01, 0.16],
  [-14, 0.47, 0.9, 1.49, 0.11, 0.13, 0.41],
  [-8, 0.21, 0.79, 1.41, 1.49, 0.22, 0.57],
  [-4, -0.02, 0.66, 1.27, 2.31, 0.4, 0.51],
  [-2, -0.13, 0.55, 1.08, 2.63, 0.69, 0.43],
  [0, -0.23, 0.43, 0.82, 2.93, 1, 0.32],
]

// Inward. On the rising board the hips move out over the pool while
// the chest folds towards the deck. On 10 m most of the throw follows
// a much shallower knee dip, with the hands still well forward at release.
const inwardBoard = [
  [-264, 0.02, -0.04, 0, 0.06, 0.32, 0],
  [-244, 0.015, -0.075, 0, 0.78, 0.02, 0.03],
  [-232, 0.01, -0.057, 0, 1.42, 0.16, 0.04],
  [-215, 0.008, -0.03, 0, 2.62, 0.4, 0.01],
  [-201, 0, -0.043, 0, 3.08, 0.31, 0],
  [-179, 0.02, -0.07, 0, 3.12, 0.02, 0],
  [-162, 0.04, -0.052, 0, 3.1, 0.19, 0],
  [-134, 0.018, -0.018, 0, 3.14, 0.52, 0],
  [-117, 0.01, -0.024, 0, 3.17, 0.44, 0],
  [-106, 0.04, -0.026, 0, 3.18, 0.38, 0],
  [-96, 0.13, 0.12, 0.18, 3.18, 0.29, 0],
  [-71, 0.63, 0.89, 1.46, 4.45, 0.01, 0.02],
  [-57, 0.87, 1.18, 1.85, 5.72, 0, 0.29],
  [-49, 0.74, 1.14, 1.87, 6.91, 0, 0.48],
  [-42, 0.72, 0.96, 1.64, 7.92, 0, 0.91],
  [-36, 0.64, 0.76, 1.32, 8.61, 0.02, 1.27],
  [-30, 0.39, 0.4, 0.94, 9.03, 0.09, 0.58],
  [-23, 0.23, 0.05, 0.56, 8.97, 0.2, 0.13],
  [-12, 0.48, -0.02, 0.16, 7.95, 0.55, 0.03],
  [-7, 0.75, 0.04, 0.08, 7.39, 0.77, 0],
  [-3, 1.08, 0.13, 0.04, 6.88, 0.91, 0],
  [0, 1.39, 0.21, 0.02, 6.48, 1, 0],
]
const inwardPlatform = [
  [-232, 0.02, 0.03, 0.05, 0.06, 0, 0],
  [-156, 0, 0.02, 0.04, 1.46, 0.04, 0.02],
  [-86, -0.01, 0.01, 0.02, 3.12, 0.53, 0],
  [-54, -0.04, 0, 0, 3.18, 0.66, 0],
  [-30, -0.11, 0.04, 0.02, 3.26, 0.73, 0],
  [-20, -0.1, 0.07, 0.23, 3.19, 0.27, 0],
  [-11, 0.04, 0.39, 1.08, 3.01, 0.01, 0.03],
  [-6, 0.23, 0.42, 0.9, 2.65, 0.04, 0.02],
  [-3, 0.39, 0.445, 0.69, 2.28, 0.07, 0],
  [-1, 0.51, 0.388, 0.405, 2.01, 0.36, 0],
  [0, 0.57, 0.28, 0.04, 1.88, 1, 0],
]

// Supported tip height in metres. The two ankle rocks build amplitude
// before the single deep press. Their extrema trail the heel motion.
const backPress = [
  [-264, 0],
  [-208, -0.085],
  [-170, 0.025],
  [-134, -0.135],
  [-94, 0.055],
  [-68, -0.04],
  [-35, -0.57],
  [-23, -0.67],
  [-12, -0.46],
  [-2, -0.086],
  [0, 0],
]
const inwardPress = [
  [-264, 0],
  [-232, -0.065],
  [-201, 0.02],
  [-162, -0.125],
  [-117, 0.055],
  [-78, -0.12],
  [-51, -0.56],
  [-28, -0.72],
  [-18, -0.65],
  [-12, -0.54],
  [-6, -0.37],
  [-2, -0.146],
  [0, 0],
]

// Fraction of hip flexion remaining through the back and reverse
// kick-out. Drive the feet away first, then finish extending the hips.
// Keep the tighter 3½ shape a little longer as the knees straighten.
const kickOut = (remaining) => [
  [0, 1],
  [0.08, 0.953],
  [0.3, remaining],
  [0.41, 0.185],
  [0.5, 0.018],
  [0.54, 0],
]
const kick = kickOut(0.512)
const tripleKick = kickOut(0.53)

// Back and reverse knees lead the hands. Inward hips close over straighter
// legs first. Hand and knee release are fractions of the opening time.
function tuckProfile(timing) {
  const { close, knees, swingDelay = 0, swing } = timing
  return {
    ...timing,
    gripEnd: Math.max(close, knees, swingDelay + swing),
    handRelease: timing.kick ? 0.18 : 0.23,
    kneeRelease: timing.kick ? 0.29 : 0.34,
    foldRange: timing.kick ? 0.93 : 1,
    arch: timing.kick ? (timing.arch ?? 0.076) : 0,
    extend: knees,
    through: true,
    chin: 0.5,
    // A single fitted contribution to the compact shape's moment per
    // unit mass (m²) across all six views. It vanishes at full extension.
    tuckInertia: 0.019,
  }
}

// Armstand back. The hips tip over the water while the heels come back
// towards the deck. The knees extend into a fast whip before hand release.
// Tick, trunk and thigh from inverted vertical, knee flexion, arm from down.
const backDrive = [
  [-88, 0, 0, 0, 0],
  [-76, 0.04, 0.16, 0, 0.05],
  [-58, 0.1, 0.31, 0, 0.06],
  [-43, 0.28, 0.33, 0.32, 0.07],
  [-34, 0.47, 0.36, 0.95, 0.07],
  [-24, 0.73, 0.32, 1.78, 0.1],
  [-19, 0.9, 0.38, 1.91, 0.11],
  [-14, 1.02, 0.51, 1.74, 0.12],
  [-10, 1.09, 0.65, 1.16, 0.12],
  [-5, 1.13, 0.83, 0.38, 0.13],
  [0, 1.14, 1.18, 0, 0.14],
]

// Huang's 6243D has a longer straight-leg tip and a much later snap at
// the knees. At release the heels are almost level with the hips.
const shortWhip = [
  [-88, 0, 0, 0, 0],
  [-67, 0.05, 0.25, 0, 0.03],
  [-43, 0.12, 0.48, 0.06, 0.06],
  [-30, 0.31, 0.74, 0.49, 0.1],
  [-21, 0.52, 0.96, 0.84, 0.12],
  [-16, 0.81, 1.08, 1.25, 0.14],
  [-10, 1.25, 1.16, 0.4, 0.16],
  [-5, 1.28, 1.31, 0.18, 0.17],
  [0, 1.37, 1.46, 0, 0.18],
]

// Share the preparation for the same apparatus and direction. Replace
// the final part of the press where the throw and leg extension diverge.
function finish(plant, ...last) {
  return [...plant.filter(([tick]) => tick < last[0][0]), ...last]
}
const backPike = {
  through: true,
  kick,
  swingDelay: 20,
  swing: 25,
  gripDelay: 32,
  gripEnd: 48,
  handRelease: 0.22,
  close: 48,
  closeDelay: 14,
  arch: 0.105,
  extend: 12,
  chin: 0.35,
}

function inwardPike(impulse, lean, arm, close, openTicks) {
  return {
    plant: finish(
      inwardBoard,
      [-23, 0.19, 0.06, 0.55, 9.29, 0.2, 0.13],
      [-12, 0.34, 0, 0.21, 8.87, 0.56, 0.04],
      [-6, 0.59, 0.04, 0.08, 8.38, 0.76, 0],
      [0, lean, 0.15, 0, 2 * Math.PI + arm, 1, 0],
    ),
    press: inwardPress,
    through: true,
    impulse,
    close,
    swing: close,
    gripDelay: 9,
    openTicks,
    openingSpan: 1.32,
  }
}

// Forward twisters carry the throw into a first pike. They lengthen and
// split the arms for twist, then the player can take a second pike.
// The faster twists leave the first pike earlier.
function forwardTwist(impulse, lean, arm, foldRange, unfold, axial) {
  return {
    plant: finish(
      forwardBoard,
      [-14, 0.28, -0.13, 0.2, 9.28, 0.62, 0],
      [-7, 0.45, -0.13, 0.09, 8.72, 0.88, 0],
      [0, lean, -0.09, 0, 2 * Math.PI + arm, 1, 0],
    ),
    through: true,
    impulse,
    swing: 26,
    close: 18,
    foldRange,
    unfold,
    twistDelay: unfold + 9,
    split: 0.94,
    axial,
    openTicks: 36,
    openingSpan: 1.29 + 0.86 * (1 - foldRange),
  }
}
const backTwist = {
  plant: finish(
    backPlatform,
    [-9, 0.14, 0.62, 1.15, 7.96, 0.24, 0.39],
    [-4, -0.21, 0.4, 0.75, 8.84, 0.55, 0.24],
    [0, -0.57, 0.28, 0.37, 9.64, 1, 0.09],
  ),
  through: true,
  swingDelay: 10,
  swing: 24,
  extend: 13,
  split: 1.08,
  close: 25,
  openTicks: 54,
  openingSpan: 1.21,
}

// Wang Zongyuan, 5337D (Guadalajara 2025) and Tian Liang, 5237D
// (Bangkok 1998). Stay long through the twist, then fold briefly
// over straight legs before the hands reach for the water.
const freeTwist = {
  ankleReach: 1.56,
  foldRange: 0.82,
  close: 17,
  openTicks: 28,
  openingSpan: 1.28,
  twistDelay: 16,
  swingDelay: 8,
  swing: 21,
  extend: 9,
}

const profiles = {
  3: {
    '205B': {
      ...backPike,
      plant: finish(
        backBoard,
        [-5, -0.1, 0.08, 0.14, 9.55, 0.82, 0.04],
        [0, -0.26, 0.08, 0.04, 10.06, 1, 0.36],
      ),
      press: backPress,
      impulse: 6.997,
      openTicks: 49,
    },
    '305B': {
      ...backPike,
      plant: finish(
        reverseTuckBoard,
        [-5, -0.18, 0.22, 0.26, 9.34, 0.77, 0.1],
        [0, -0.35, 0.2, 0.22, 10.04, 1, 0.15],
      ),
      impulse: 13.409,
      openTicks: 53,
    },
    '405B': inwardPike(6.489, 0.95, 1.55, 28, 42),
    '407B': inwardPike(6.796, 1.13, 1.03, 23, 41),
    '5152B': forwardTwist(13.809, 0.98, 0.48, 0.92, 48, 0.017548),
    '5154B': forwardTwist(14.383, 0.77, 1.63, 0.84, 41, 0.01339),
    '5156B': forwardTwist(14.569, 0.65, 1.96, 0.8, 36, 0.011621),
    '109C': { ...forward3, plant: forwardBoard },
    '5337D': {
      ...reverse,
      ...freeTwist,
      plant: finish(
        reverseBoard,
        [-9, -0.06, 0.1, 0.17, 9.22, 0.62, 0],
        [-5, -0.17, 0.06, 0.11, 9.59, 0.87, 0],
        [0, -0.35, 0.05, 0.09, 9.81, 1, 0],
      ),
      impulse: 14.46,
      axial: 0.0100984,
    },
    // Xie keeps one arm high as the other sweeps down. Stay long
    // through the last half twist before taking the calves.
    '5353B': {
      ...reverse,
      plant: reverseBoard,
      swingDelay: 15,
      split: 1.52,
      twistDelay: 20,
      kick: [
        [0, 1],
        [0.14, 0.96],
        [0.52, 0.57],
        [0.96, 0.3],
        [1.31, 0.19],
        [1.56, 0],
      ],
      handRelease: 0.5,
      axial: 0.0149318,
    },
    '207C': tuckProfile({
      plant: backBoard,
      press: backPress,
      impulse: 7.205,
      close: 32,
      knees: 26,
      swingDelay: 13,
      swing: 24,
      gripDelay: 19,
      openTicks: 50,
      kick: tripleKick,
    }),
    '307C': tuckProfile({
      plant: reverseTuckBoard,
      impulse: 13.729,
      close: 29,
      knees: 25,
      swingDelay: 8,
      swing: 24,
      gripDelay: 17,
      openTicks: 58,
      kick: tripleKick,
    }),
    '407C': tuckProfile({
      plant: inwardBoard,
      press: inwardPress,
      impulse: 7.008,
      close: 23,
      kneeDelay: 3,
      knees: 23,
      swing: 23,
      gripDelay: 8,
      openTicks: 48,
      openingSpan: 1.23,
    }),
  },
  10: {
    '109C': { ...forward10, plant: forwardPlatform },
    '207B': {
      ...backPike,
      kick: tripleKick,
      plant: finish(
        backPlatform,
        [-9, 0.19, 0.79, 1.39, 7.85, 0.19, 0.56],
        [-4, -0.16, 0.58, 1.04, 8.64, 0.43, 0.46],
        [0, -0.55, 0.35, 0.48, 9.37, 1, 0.54],
      ),
      impulse: 3.81,
      close: 40,
      closeDelay: 7,
      gripEnd: 43,
      arch: 0.09,
      openTicks: 57,
    },
    '305C': tuckProfile({
      plant: finish(
        reverseTuckPlatform,
        [-4, 0.06, 0.51, 1.02, 2.3, 0.46, 0.26],
        [0, -0.16, 0.29, 0.49, 3.18, 1, 0.34],
      ),
      impulse: 2.878,
      close: 40,
      knees: 35,
      swingDelay: 14,
      swing: 25,
      gripDelay: 21,
      openTicks: 70,
      arch: 0.086,
      kick,
    }),
    '5237D': {
      ...backTwist,
      ...freeTwist,
      plant: finish(
        backPlatform,
        [-9, 0.08, 0.55, 1.05, 8.13, 0.31, 0.3],
        [-4, -0.23, 0.39, 0.62, 9.05, 0.73, 0.14],
        [0, -0.5, 0.23, 0.21, 9.62, 1, 0.06],
      ),
      impulse: 3.93,
      axial: 0.0100623,
    },
    '5253B': { ...backTwist, impulse: 3.669, twistDelay: 24, axial: 0.0111495 },
    // Cao in Paris is almost straight at toe-off. The extra twist
    // leaves only a brief transition from crossed arms to full pike.
    '5255B': {
      ...backTwist,
      plant: finish(
        backTwist.plant,
        [-4, -0.21, 0.36, 0.63, 8.84, 0.55, 0.24],
        [0, -0.54, 0.27, 0.16, 9.82, 1, 0.06],
      ),
      impulse: 3.65,
      twistDelay: 15,
      swingDelay: 7,
      swing: 22,
      close: 17,
      axial: 0.0125786,
    },
    '6243D': {
      ...armstand,
      whip: shortWhip,
      incoming: -2.66,
      impulse: 1.857,
      axial: 0.0174356,
      openTicks: 42,
      close: 19,
    },
    '6245D': { ...armstand, whip: backDrive, incoming: -1.46 },
    '207C': tuckProfile({
      plant: backPlatform,
      impulse: 3.963,
      close: 34,
      knees: 27,
      swingDelay: 10,
      swing: 25,
      gripDelay: 19,
      openTicks: 76,
      kick: tripleKick,
    }),
    '307C': tuckProfile({
      plant: reverseTuckPlatform,
      impulse: 3.538,
      close: 31,
      knees: 29,
      swingDelay: 12,
      swing: 23,
      gripDelay: 17,
      openTicks: 67,
      kick: tripleKick,
    }),
    '407C': tuckProfile({
      plant: inwardPlatform,
      ankleFlex: 0.34,
      impulse: 2.924,
      close: 25,
      kneeDelay: 6,
      knees: 24,
      swingDelay: 3,
      swing: 25,
      gripDelay: 12,
      openTicks: 70,
      openingSpan: 1.19,
    }),
  },
}
export function motionProfile(height, code) {
  return profiles[height]?.[code] ?? null
}

export function plantAngles(s, age) {
  const keys = s.profile?.plant
  if (!keys) return null
  const [lean, thigh, kneeFlex, arm, heel, bend] = [1, 2, 3, 4, 5, 6].map((i) =>
    curve(age, keys, i, s.profile.through),
  )
  const circle = keys.at(-1)[4] > 2 * Math.PI ? 2 * Math.PI : 0
  return { lean, thigh, kneeFlex, arm, heel, bend, circle }
}

export function armstandDrive(s, age) {
  const [trunk, thigh, kneeFlex, arm] = [1, 2, 3, 4].map((i) => curve(age, s.profile.whip, i, true))
  const fold = (thigh - trunk) / 2.76
  const scoop = trunk - arm
  // The press takes up some of the lean as the shoulders pass over the
  // hands. Keep the balance error itself for the player's drive penalty.
  const lean = s.sway * (1 - 0.9 * Math.min(1, trunk / 1.1))
  const angle = s.origin + lean - trunk - 1.37 * fold
  // Counter-rotate the wrists as the shoulders travel over fixed hands.
  return {
    angle,
    fold: fold / s.profile.foldRange,
    kneeFlex,
    armSet: Math.PI - 0.12 - 1.37 * fold - scoop,
    reach: 1,
    scoop,
    handRoll: Math.PI - arm + lean,
  }
}
