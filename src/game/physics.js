import { waterContact, flightPose, rotationStep } from './pose.js'
import { lookupDive } from './catalogue.js'
import { livePanel } from '../composables/useScoreTrim.js'

export const HZ = 120
const gravity = 9.81
const target = 7 * Math.PI // Forward 3½
const streamlined = { x: 0, y: 0, angle: Math.PI, fold: 0, armSet: 0, grip: 0, reach: 1 }
const reachLength = waterContact(streamlined).depth
const entryInertia = flightPose(streamlined).inertia
const openingTicks = (height) => (height === 3 ? 42 : 45)
const lastOpening = 26
const openingSpan = (height) => (height === 3 ? 1.265 : 1.195)
const toDegrees = 180 / Math.PI
export const clamp = (x) => Math.max(0, Math.min(1, x))
export const smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x))

// Board contact and the preceding hurdle are measured backwards from toe-off.
// Side views of the two 107Bs in the 2021 Chinese National Games finals.
// The platform has a travelling skip, the springboard a much higher hurdle.
export const footwork = (height) =>
  height === 3
    ? { walkTicks: 339, contact: 71, hurdle: 92, throwTicks: 20 }
    : { walkTicks: 213, contact: 25, hurdle: 52, throwTicks: 14 }

export function start(height) {
  const { dd } = lookupDive(height, '107B')
  const { walkTicks, hurdle, contact } = footwork(height)
  const launchTick = walkTicks + hurdle + contact
  return {
    height,
    dd,
    tick: 0,
    phase: 'approach',
    launchTick,
    idealDrive: launchTick - (height === 3 ? 22 : 17),
    driveTick: null,
    pikeTick: null,
    openTick: null,
    grip: 0,
    sweep: 0,
    board: 0,
    pressed: false,
    quality: 0,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    angle: 0,
    momentum: 0,
    fold: 0,
    reach: 0,
    peakFold: 0,
    contactTick: null,
    contactX: null,
    immersion: 0,
    scoop: 0,
    armSet: 0,
    result: null,
  }
}

// Prescribed foot loading while supported. Tip deflection in metres, relative to
// the unloaded board. The hurdle and the final two-foot press are separate.
function displacement(s) {
  const t = (s.tick - s.launchTick) / HZ
  if (s.height === 10) return 0
  const { contact, hurdle } = footwork(s.height)
  const left = s.launchTick - s.tick
  // A weaker drive also excites a smaller free oscillation. Keep the tip
  // below the departing toes even if the player releases much too early.
  if (t >= 0) return (0.19 + 0.07 * s.quality) * Math.exp(-4.5 * t) * Math.sin(19 * t)
  // Small two-foot bounce, unloaded interval, then the one-foot plant.
  if (left > contact + hurdle) {
    if (s.tick < 186) return 0
    if (s.tick <= 226) return -0.22 * Math.sin((Math.PI * (s.tick - 186)) / 40)
    if (s.tick < 279) return 0.09 * Math.sin((2 * Math.PI * (s.tick - 226)) / 53)
    return -0.36 * Math.sin((Math.PI * (s.tick - 279)) / 60)
  }
  if (left > contact) {
    const u = (contact + hurdle - left) / hurdle
    return 0.17 * Math.sin(Math.PI * 3 * u) + 0.14 * smooth((u - 0.8) / 0.2)
  }
  // The feet catch a rising tip. Its deepest bend coincides with the arm
  // drive, after which the short rebound delivers the take-off impulse.
  const u = 1 - left / contact
  const bottom = 1 - (s.launchTick - s.idealDrive) / contact
  if (u < bottom) return 0.14 - 0.86 * smooth(u / bottom)
  return -0.72 * Math.cos(((Math.PI / 2) * (u - bottom)) / (1 - bottom))
}

export function driveQuality(s) {
  const release = s.driveTick ?? Math.max(s.tick, s.idealDrive)
  const timing = Math.abs(release - s.idealDrive) / (s.height === 3 ? 36 : 30)
  return 1 - clamp(timing) ** 1.5
}

// One continuous shoulder motion on either side of toe-off (age zero).
// First reach up, then throw forwards against the support, then close.
export function throwPose(height, age, quality) {
  const { throwTicks } = footwork(height)
  const spring = height === 3
  const pitch = spring ? 0.14 : 0.13
  const throwProgress = smooth(1 + age / throwTicks)
  // The board has time to recoil under the descending hands. On the
  // platform the hands are still reaching forwards as the toes leave.
  const lean = spring ? 1.68 : 0.94
  const releaseArm = spring ? 0.18 : 1.38
  const upright = Math.PI + pitch - 0.12 - 0.5 * (1 - quality)
  const release = releaseArm + lean - 0.12
  const armSet = (upright + (release - upright) * throwProgress) * (1 - smooth(age / (spring ? 13 : 19)))
  const fold = ((lean - pitch) / 2.76) * throwProgress
  return { fold, angle: pitch + 1.39 * fold, armSet }
}

// Specific impulse over the entire two-foot contact. The board also
// returns stored energy, whereas the platform only redirects the run.
const normalImpulse = (s) => (s.height === 3 ? 13.63 : 4.87) + 1.12 * s.quality

// The external torque comes from the reaction at the feet. Approximate its
// integral with a smooth ramp over the supported throw. Once the toes leave,
// the arms and legs can redistribute this angular momentum but cannot add any.
function drive(s) {
  const { throwTicks } = footwork(s.height)
  const left = s.launchTick - s.tick
  if (left >= throwTicks) return
  s.quality = driveQuality(s)
  const lever = s.height === 3 ? 0.0731 : 0.16931
  const fraction = smooth(1 - left / throwTicks) - smooth(1 - (left + 1) / throwTicks)
  s.momentum += normalImpulse(s) * lever * fraction
}

function launch(s) {
  s.phase = 'flight'
  const spring = s.height === 3
  Object.assign(s, throwPose(s.height, 0, s.quality))
  // Translate the articulated diver until the toes are still on the tip.
  const tip = waterContact(s)
  s.launchX = s.x = -tip.x
  s.launchY = s.y = s.height + tip.depth
  // Approximate the support reaction with one impulse per unit mass. It
  // arrests the hurdle descent and counters gravity during the press.
  // Its effective moment arm about the mass centre supplies forward spin.
  const { hurdle, contact } = footwork(s.height)
  const incoming = (-gravity * hurdle) / (2 * HZ)
  s.vy = incoming + normalImpulse(s) - (gravity * contact) / HZ
  s.vx = (spring ? 1.61 : 1.51) + 0.14 * (1 - s.quality)
  const flightTime = (s.vy + Math.sqrt(s.vy ** 2 + 2 * gravity * (s.y - reachLength))) / gravity
  s.entryTick = s.tick + Math.ceil(flightTime * HZ)
  if (s.pressed) s.pikeTick = s.tick
}

// The legs leave the hands first. The arms pass the thighs, sweep ahead
// of the head, then lock by the ears with flat hands before immersion.
function shape(s, tick, before) {
  const age = tick - s.launchTick
  const closing = s.pikeTick === null ? 0 : tick - s.pikeTick
  const opening =
    s.openTick === null ? 0 : (tick - s.openTick) / Math.min(openingTicks(s.height), s.entryTick - s.openTick)
  const set = throwPose(s.height, age, s.quality)
  const closeTicks = s.height === 3 ? 19 : 27
  const initial = set.fold * (1 - smooth((age - closeTicks) / 24))
  const pike = initial + (1 - initial) * smooth(closing / closeTicks)
  // Unfold the hips as the hands come up. Let the legs trail the
  // shoulders through the last quarter turn, then finish the line.
  s.fold = pike * (1 - smooth((opening - 0.1) / openingSpan(s.height)))
  s.armSet = set.armSet
  s.grip = smooth((closing - 4) / (closeTicks - 4)) * (1 - smooth(opening / 0.37))
  // On springboard the hands push past the calves as the knees move away.
  // The longer platform opening allows them to trail nearer the thighs.
  s.sweep = (s.height === 3 ? 0.99 : 0.27) * smooth(opening / 0.3) * (1 - smooth((opening - 0.37) / 0.3))
  s.reach = smooth((opening - 0.32) / 0.38)
  const after = flightPose(s)
  s.angle += rotationStep(before, after, s.momentum / HZ)
  return after
}

// Use the same articulated motion as the actual release. This is strictly
// a timing cue, with no correction applied to the real rotation.
export function openingMeter(s) {
  if (s.phase !== 'flight' || s.pikeTick === null) return 0
  const projected = { ...s, openTick: s.tick }
  let pose = flightPose(s)
  const complete = Math.ceil(openingTicks(s.height) * (0.1 + openingSpan(s.height)))
  const end = Math.min(s.tick + complete, s.entryTick)
  for (let i = s.tick + 1; i <= end; i++) pose = shape(projected, i, pose)
  return (projected.angle + pose.lean + ((s.entryTick - end) * s.momentum) / (entryInertia * HZ)) / target
}

// Practice estimate only. The panel arithmetic is DivingHQ's, the continuous
// execution curve is a game heuristic, not an official deduction schedule.
function estimate(s) {
  // The arm and trunk line hits first. The legs follow through as the
  // hands go under, so evaluate this same line in the opening cue.
  const line = s.angle + flightPose(s).lean
  const error = (line - target) * toDegrees
  const failed = Math.abs(error) >= 90 || s.peakFold < 0.35
  const cap = failed ? 0 : 10
  const execution =
    10 - Math.abs(error) / 10 - 2 * (1 - s.quality) - 3 * s.fold - 2 * (1 - s.peakFold) - 1.5 * (1 - s.reach)
  const awards = [0, -0.35, 0.15, 0.45, -0.2, 0.3, -0.5].map((delta, i) => ({
    judge_number: i + 1,
    value: Math.max(0, Math.min(cap, Math.round((execution + delta) * 2) / 2)),
  }))
  const { slots, total } = livePanel(awards, 7, 'individual', s.dd)
  const hint =
    s.pikeTick === null || s.peakFold < 0.5
      ? 'pikeHint'
      : error < -12
        ? 'later'
        : error > 12
          ? 'earlier'
          : 'clean'
  return { error, failed, hint, slots, points: Number(total.toFixed(2)), turns: line / (2 * Math.PI) }
}

export function input(s, action) {
  if (action === 'driveUp' && s.phase === 'approach' && s.driveTick === null) s.driveTick = s.tick
  if (s.openTick !== null || s.contactTick !== null) return
  if (action === 'pike') {
    s.pressed = true
    if (s.phase === 'flight' && s.pikeTick === null) s.pikeTick = s.tick
  }
  if (action === 'open') {
    s.pressed = false
    if (s.phase === 'flight') s.openTick = s.tick
  }
}

// Continue from the actual ballistic velocity and residual somersault.
// As the arms, head, and trunk pass through the surface, progressively
// more area meets the water. A broadside impact has much greater drag.
function enter(s, contact, time) {
  s.contactX = contact.x
  s.contactTick = s.tick
  s.phase = 'entry'
  s.result = estimate(s)
  s.impactSpeed = s.sinkSpeed = gravity * time - s.vy
  s.drift = s.vx
  s.spin = s.momentum / flightPose(s).inertia
  s.immersion = contact.immersion
  s.entryFold = s.fold
  s.broadside = Math.sin(s.result.error / toDegrees) ** 2
  s.rip =
    contact.part === 'palm' || contact.part === 'fingers'
      ? s.reach * (1 - smooth(Math.abs(s.result.error) / 55))
      : 0
  // Entry speed and the exposed cross-section set the scale of the plume.
  s.splash = (s.impactSpeed / 11) * (0.19 + 0.61 * (1 - s.rip) + 0.48 * s.broadside)
}

function submerge(s) {
  const elapsed = (s.tick - s.contactTick) / HZ
  const wet = s.immersion
  // Quadratic drag integrated over one short step. The submerged volume
  // also displaces water, reducing the net downward acceleration.
  const drag = 0.118 + 0.105 * wet + 0.5 * s.scoop + (1.8 * s.broadside + 0.45 * (1 - s.rip)) * Math.sqrt(wet)
  const speed = (s.sinkSpeed + (gravity * (1 - wet)) / HZ) / (1 + (drag * s.sinkSpeed) / HZ)
  s.y -= (speed + s.sinkSpeed) / (2 * HZ)
  s.sinkSpeed = speed
  s.drift *= Math.exp((-speed * (2.15 + wet)) / HZ)
  s.x += s.drift / HZ

  // The hands and head start a forward roll under the surface. Pivot
  // the trunk first, letting the trailing legs pass through the same hole.
  // A missed dive keeps its error instead of being pulled upright.
  const curl = s.rip * smooth((-s.y + 0.22) / 2.1)
  // The last part of the opening overlaps immersion. Until the shoulders
  // meet the water the trailing legs still have their airborne speed.
  const remaining = clamp(1 - (elapsed * s.impactSpeed) / 0.92)
  const fold = s.entryFold * remaining ** 2 + 0.78 * curl
  const resistance = 6 + 14 * wet + (31 + 106 * wet) * smooth((wet - 0.24) / 0.22)
  s.spin *= Math.exp(-resistance / HZ)
  s.angle += s.spin / HZ + 1.01 * Math.max(0, fold - s.fold) + (2.4 * curl) / HZ
  s.fold = fold
  s.scoop = 1.28 * curl
  s.immersion = waterContact(s).immersion
  if (elapsed >= 0.8) s.phase = 'done'
}

export function step(s, actions = []) {
  if (s.phase === 'done') return
  for (const action of actions) input(s, action)
  s.tick++
  s.board = displacement(s)
  if (s.phase === 'approach') {
    drive(s)
    if (s.tick === s.launchTick) {
      s.driveTick ??= s.tick
      launch(s)
    }
    return
  }
  if (s.phase === 'entry') return submerge(s)
  const time = (s.tick - s.launchTick) / HZ
  s.x = s.launchX + time * s.vx
  s.y = s.launchY + time * (s.vy - (gravity * time) / 2)
  // If the player hangs on, leave just enough time to extend the arms.
  // The excess somersault rotation remains, and can still fail the dive.
  if (s.openTick === null && s.tick >= s.entryTick - lastOpening) {
    s.openTick = s.tick
    s.pressed = false
  }
  shape(s, s.tick, flightPose(s))
  s.peakFold = Math.max(s.peakFold, s.fold)
  if (s.y > 1.6) return
  const contact = waterContact(s)
  if (contact.depth >= 0) enter(s, contact, time)
}
