import { waterContact, flightPose, handSupport, rotationStep } from './pose.js'
import { gripAfterTwist, technique, progress, squareUp, turn } from './rotation.js'
import { recordEntry, contactTrace } from './entry.js'
import { curve, supportPlan, balance, plantAngles, armstandDrive, motionProfile } from './support.js'
import { lookupDive } from './catalogue.js'
import { launchTrace, observeFlight, entryTrace } from './observations.js'
import { scoreDive } from './judging.js'

export const HZ = 120
const gravity = 9.81

const streamlined = { x: 0, y: 0, angle: Math.PI, fold: 0, armSet: 0, grip: 0, reach: 1 }
const reachLength = waterContact(streamlined).depth
const entryInertia = flightPose(streamlined).inertia
const openingTicks = (s) => s.profile?.openTicks ?? (s.height === 3 ? 42 : 45)
// Even a last-moment release needs time to move the limbs. A compact
// diver may still be airborne past the projected hands-first entry.
const minimumOpeningTicks = 26
const openingSpan = (s) =>
  s.profile?.openingSpan ?? (s.spinSign < 0 || s.twistTarget ? 0.94 : s.height === 3 ? 1.265 : 1.195)
const toDegrees = 180 / Math.PI
export const clamp = (x) => Math.max(0, Math.min(1, x))
export const smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x))

// Board contact and the preceding hurdle are measured backwards from toe-off.
// Side views of the two 107Bs in the 2021 Chinese National Games finals.
// The platform has a travelling skip, the springboard a much higher hurdle.
export const footwork = (height) => supportPlan(height, { running: true })

export function start(height, code = '107B') {
  const dive = lookupDive(height, code)
  if (!dive) throw new RangeError('Unknown dive for this height')
  const motion = technique(dive)
  const plan = supportPlan(height, motion, code)
  const launchTick = plan.walkTicks + plan.hurdle + plan.contact
  return {
    height,
    code,
    attempt: 1,
    dive,
    dd: dive.dd,
    plan,
    ...motion,
    profile: motionProfile(height, code),
    twist: 0,
    tilt: 0,
    twisting: false,
    twistTick: null,
    squareTick: null,
    twistAssist: null,
    steer: 0,
    sway: 0,
    swaySpeed: 0,
    steadyTicks: 0,
    lossTick: null,
    movedHandTick: null,
    feetDownTick: null,
    tuck: 0,
    kneeFlex: 0,
    arch: 0,
    wetAt: {},
    submergedTick: null,
    clearance: { head: Infinity, hand: Infinity, foot: Infinity },
    tick: 0,
    phase: 'approach',
    launchTick,
    idealDrive:
      plan.dipTick == null
        ? launchTick - (height === 3 ? 22 : 17)
        : Math.round(plan.dipTick + (launchTick - plan.dipTick) / 4),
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
    angle: motion.origin,
    momentum: 0,
    fold: 0,
    reach: motion.armstand ? 1 : 0,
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
  const { contact, hurdle } = s.plan
  const left = s.launchTick - s.tick
  // A weaker drive also excites a smaller free oscillation. Keep the tip
  // below the departing toes even if the player releases much too early.
  if (t >= 0) return (0.19 + 0.07 * s.quality) * Math.exp(-4.5 * t) * Math.sin(19 * t)
  if (s.profile?.press) return curve(-left, s.profile.press, 1, true)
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
  const tolerance = s.height === 3 ? 36 : 30
  const dip = s.plan.dipTick
  if (dip != null) {
    // The legs can still drive against the support as they start to
    // extend. Past halfway the available time for a push falls to zero.
    const rise = (s.launchTick - dip) / 2
    const miss = Math.max((dip - release) / tolerance, (release - dip - rise) / rise)
    return 1 - clamp(miss) ** 1.5
  }
  const timing = Math.abs(release - s.idealDrive) / tolerance
  return (1 - clamp(timing) ** 1.5) * (s.armstand ? 1 - clamp(Math.abs(s.sway) * 2) : 1)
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

// Direction-specific throws reach the same joint positions on the last
// supported frame and the first airborne frame.
export function releasePose(s, age) {
  if (s.armstand) return armstandDrive(s, age)
  const plant = plantAngles(s, age)
  if (plant) {
    const { lean, thigh, arm, kneeFlex, bend } = plant
    const fold = (thigh + lean) / 2.76
    // Unwrap an arm circle once for the entire plant, including the backswing.
    const armSet = arm - plant.circle + lean - 0.12
    return {
      angle: lean - 1.37 * fold,
      fold: fold / (s.profile.foldRange ?? 1),
      kneeFlex,
      armSet,
      elbowFlex: bend,
      ankleFlex: s.profile.ankleFlex ?? 0,
    }
  }
  return throwPose(s.height, age, s.quality)
}

// Effective perpendicular lever (metres) of the support impulse. A dive
// gets its spin here, before release, never from an in-flight target.
const levers = {
  3: {
    '107B': 0.0731,
    '109C': 0.060053,
    '205B': 0.12666,
    '207C': 0.148656,
    '305B': 0.063461,
    '307C': 0.076338,
    '405B': 0.115245,
    '407B': 0.149888,
    '407C': 0.133115,
    '5152B': 0.07513,
    '5154B': 0.078631,
    '5156B': 0.083373,
    '5337D': 0.05933,
    '5353B': 0.083395,
  },
  10: {
    '107B': 0.16931,
    '109C': 0.14231,
    '207B': 0.21903,
    '207C': 0.207231,
    '305C': 0.214449,
    '307C': 0.229588,
    '407C': 0.248738,
    '5237D': 0.16345,
    '5253B': 0.211901,
    '5255B': 0.2314,
    '6243D': 0.578386,
    '6245D': 0.557365,
  },
}

// Specific impulse over the entire two-foot contact. The board also
// returns stored energy, whereas the platform only redirects the run.
const normalImpulse = (s) => {
  if (s.profile) return s.profile.impulse + (s.armstand ? 0.55 : 1.12) * s.quality
  return (s.height === 3 ? 13.63 : 4.87) + 1.12 * s.quality
}

// The reaction at the hands or feet supplies the torque. Approximate its
// integral with a smooth ramp over the supported throw. After release,
// the arms and legs can redistribute this angular momentum but cannot add any.
function drive(s) {
  const { throwTicks } = s.plan
  const left = s.launchTick - s.tick
  if (left >= throwTicks) return
  s.quality = driveQuality(s)
  const lever = levers[s.height][s.code]
  const fraction = smooth(1 - left / throwTicks) - smooth(1 - (left + 1) / throwTicks)
  s.momentum += s.spinSign * normalImpulse(s) * lever * fraction
}

export function pivot(s) {
  if (s.armstand) {
    // For the back whip the fingers point into the deck, with the heel
    // of the hand on the lip. The pivot tracks the fingertips.
    return -0.11 - (s.movedHandTick === null ? 0 : 0.08 * smooth((s.tick - s.movedHandTick) / 14))
  }
  return s.facing === -1 ? -0.1 : 0
}
function launch(s) {
  s.phase = 'flight'
  const spring = s.height === 3
  const release = releasePose(s, 0)
  if (s.profile) s.release = release
  Object.assign(s, release)
  // The final point of support is on the lip as the diver leaves it.
  const tip = s.armstand ? handSupport(s) : waterContact(s)
  s.launchX = s.x = -tip.x + pivot(s)
  s.launchY = s.y = s.height + tip.depth
  // Approximate the support reaction with one impulse per unit mass. It
  // arrests the hurdle descent and counters gravity during the press.
  // Its effective moment arm about the mass centre supplies forward spin.
  const { hurdle, contact } = s.plan
  // The armstand push first arrests the descent of the hips during
  // the knee dip. The hips can still be descending as the hands leave.
  const incoming = s.armstand ? s.profile.incoming : (-gravity * hurdle) / (2 * HZ)
  s.vy =
    incoming +
    normalImpulse(s) -
    (gravity * (s.running ? contact : s.armstand ? 10 : s.height === 3 ? 40 : 26)) / HZ
  s.vx =
    (s.armstand ? 1.6 : s.dive.direction === 1 ? (spring ? 1.61 : 1.51) : spring ? 1.88 : 1.62) +
    0.14 * (1 - s.quality)
  const flightTime = (s.vy + Math.sqrt(s.vy ** 2 + 2 * gravity * (s.y - reachLength))) / gravity
  s.entryTick = s.tick + Math.ceil(flightTime * HZ)
  s.observations = launchTrace(s)
  if (s.pressed) s.pikeTick = s.tick
  if (s.twisting) s.twistTick = s.tick
}

// Back and reverse openings. In the 205B and 207C side views the
// straightening legs slide past the hands. The elbows then fold as
// the hands draw up the chest and pass the face, before locking out.
// Fraction of opening, upper arm from trunk down, elbow flexion (rad).
const draw = [
  [0, 0.12, 0],
  [0.26, 0.56, 0],
  [0.42, 0.36, 0.04],
  [0.5, 0.16, 0.36],
  [0.59, -0.07, 1.54],
  [0.67, 0.04, 2.39],
  [0.73, 0.54, 2.41],
  [0.8, 1.42, 1.95],
  [0.9, 2.77, 0.58],
  [0.96, Math.PI, 0],
]

// The legs leave the hands first. The arms pass the thighs, sweep ahead
// of the head, then lock by the ears with flat hands before immersion.
function shape(s, tick, before) {
  const age = tick - s.launchTick
  if (s.twistTarget) turn(s, tick, HZ)
  const closing =
    s.pikeTick === null
      ? 0
      : tick - Math.max(s.pikeTick, s.squareTick === null ? 0 : s.squareTick + gripAfterTwist)
  let opening = 0
  if (s.openTick !== null) {
    const duration = Math.min(openingTicks(s), s.entryTick - s.openTick)
    opening = (tick - s.openTick) / Math.max(minimumOpeningTicks, duration)
  }
  const set = s.release ?? releasePose(s, age)
  const closeTicks = s.profile?.close ?? (s.twistTarget || s.height === 3 ? 19 : 27)
  const unfold = s.profile?.unfold
  const firstPike = unfold ? 1 - smooth((age - unfold) / 24) : 0
  const initial = unfold
    ? (set.fold + (1 - set.fold) * smooth(age / 26)) * firstPike
    : set.fold * (1 - smooth(s.twistTarget ? age / 18 : (age - closeTicks) / 24))
  const gatherAt = s.profile?.closeDelay ?? 0
  const pike = initial + (1 - initial) * smooth((closing - gatherAt) / (closeTicks - gatherAt))

  const hips = s.profile?.kick ? curve(opening, s.profile.kick) : 1 - smooth((opening - 0.1) / openingSpan(s))
  s.fold = pike * hips
  // Drive the feet away before looking back. Hold the shallow arch
  // while the hands pass the face, then return the head between the arms.
  if (s.profile?.arch) {
    s.arch = s.profile.arch * smooth((opening - 0.43) / 0.2)
    s.chinUp = 0.12 * smooth((opening - 0.5) / 0.14) * (1 - smooth((opening - 0.69) / 0.2))
  }
  if (s.dive.position === 'C') {
    const delay = s.profile?.kneeDelay ?? 2
    const knees = s.profile?.knees ?? closeTicks
    s.tuck =
      smooth((closing - delay) / (knees - delay)) * (1 - smooth(opening / (s.profile?.kneeRelease ?? 0.55)))
  }
  const gripDelay = s.profile?.gripDelay ?? 4
  const gripEnd = s.profile?.gripEnd ?? closeTicks
  s.grip =
    smooth((closing - gripDelay) / (gripEnd - gripDelay)) *
    (1 - smooth(opening / (s.profile?.handRelease ?? 0.37)))
  if (unfold) {
    // The preliminary fold is part of the take-off, independent of the
    // player's later grip. Sweep the arms clear before the torso unwinds.
    const gather = smooth((age - 12) / 18) * (1 - smooth((age - unfold + 3) / 14))
    s.grip = Math.max(s.grip, gather * hips)
  }
  const push = s.armstand ? 1 - smooth(age / 12) : 0
  if (s.profile) {
    // The take-off bend gives way to the player's knee lift. Let the
    // arms finish the throw before bringing the hands to the shins.
    const swing = smooth((age - (s.profile.swingDelay ?? 0)) / s.profile.swing)
    s.kneeFlex = set.kneeFlex * (1 - smooth(age / (s.profile.extend ?? 8))) * (1 - s.tuck)
    // Finish pointing the toes as the heels leave the platform.
    s.ankleFlex = (set.ankleFlex ?? 0) * (1 - smooth(age / 8))
    s.armSet = set.armSet * (1 - swing)
    s.elbowFlex = (set.elbowFlex ?? 0) * (1 - swing)
    if (s.dive.position === 'C' && s.spinSign < 0) {
      // Fold the forearm near the head on back and reverse take-offs.
      s.elbowFlex += 0.62 * smooth(age / 16) * (1 - swing)
    }
    if (s.twistTarget) {
      const splitAge = age - (unfold ? unfold + 1 : 9)
      s.split = s.profile.split * smooth(splitAge / 14) * (1 - smooth((splitAge - 14) / 12))
    }
    if (s.armstand) {
      s.scoop = set.scoop * push
      // A weak push leaves less clearance. Draw the forearms up as
      // the palms lift, before separating the arms for the twist.
      s.elbowFlex += 0.6 * (1 - s.quality) * smooth(age / 8) * (1 - smooth((age - 13) / 11))
      s.handRoll = set.handRoll * (1 - smooth(age / 10))
    }
    if (s.profile.ankleReach) {
      // Free twists finish with a brief reach towards the ankles.
      // Sweep straight arms through to entry as the legs rise.
      const lift = (s.profile.ankleReach - 0.12) * Math.max(0, pike)
      s.reach = smooth((opening - 0.14) / 0.57)
      s.drawAngle = 0.12 + s.armSet + lift + (Math.PI - 0.12 - lift) * s.reach
      s.reachBehind = 0.13 * smooth((opening - 0.65) / 0.12)
    } else if (s.spinSign < 0 && opening > 0) {
      // Keep these rotations in the same solver as the hips so moving
      // the arms changes angular velocity even before the hands meet.
      // After an odd half twist the chest faces into the rotation.
      // Hands reach their entry line earlier while the hips are still bent.
      const path = opening * (s.twistTarget ? 1.36 : 1.16)
      // Finish the draw before impact. The shoulders open past the ears
      // while the hands turn flat, keeping the elbows straight.
      s.reachBehind = 0.13 * smooth((path - 0.89) / 0.15)
      s.reach = smooth((path - 0.46) / 0.5)
      s.drawAngle = curve(path, draw) + s.armSet + 0.365 * s.grip
      s.elbowFlex += curve(path, draw, 2)
    } else {
      s.sweep = (s.twistTarget ? 0.68 : 0.98) * smooth(opening / 0.36) * (1 - smooth((opening - 0.48) / 0.42))
      s.reach = Math.max(push, smooth((opening - 0.53) / 0.42))
    }
  } else {
    s.armSet = s.armstand ? (Math.PI - 0.12) * (1 - smooth(age / 19)) : set.armSet
    // On springboard the hands push past the calves as the knees move away.
    // The longer platform opening allows them to trail nearer the thighs.
    s.sweep = (s.height === 3 ? 0.99 : 0.27) * smooth(opening / 0.3) * (1 - smooth((opening - 0.37) / 0.3))
    s.reach = Math.max(push, smooth((opening - 0.32) / 0.38))
  }
  const after = flightPose(s)
  s.angle += rotationStep(before, after, (s.momentum * Math.cos(s.tilt)) / HZ, Math.cos(s.twist))
  return after
}

// Use the same articulated motion as the actual release. This is strictly
// a timing cue, with no correction applied to the real rotation.
export function openingMeter(s) {
  if (s.phase !== 'flight' || s.pikeTick === null) return 0
  const projected = { ...s, openTick: s.tick }
  let pose = flightPose(s)
  // Project the full hip path, including any extension after the arm draw.
  const kick = s.profile?.kick
  const complete = Math.ceil(openingTicks(s) * (kick ? Math.max(1, kick.at(-1)[0]) : 0.1 + openingSpan(s)))
  const end = Math.min(s.tick + complete, s.entryTick)
  for (let i = s.tick + 1; i <= end; i++) pose = shape(projected, i, pose)
  return (
    (progress(projected, pose) + ((s.entryTick - end) * Math.abs(s.momentum)) / (entryInertia * HZ)) /
    s.target
  )
}

// Coaching uses the unwrapped orientation and the actual input history.
// The referee and judges receive motion evidence separately.
function impact(s) {
  // Compare the same arm line used by the opening cue at the instant
  // the first body part hits the water, even if the hands never reached.
  const line = progress(s, flightPose(s))
  const error = (line - s.target) * toDegrees
  const twistError = (s.twist - s.twistTarget) * toDegrees
  let hint = 'clean'
  if (s.twisting) hint = 'twistEarlier'
  else if (s.pressed) hint = 'openHint'
  else if (Math.abs(twistError) > 12) hint = twistError < 0 ? 'twistLater' : 'twistEarlier'
  else if (s.pikeTick === null || s.peakFold < 0.5) hint = 'pikeHint'
  else if (Math.abs(error) > 12) hint = error < 0 ? 'later' : 'earlier'
  return {
    error,
    twistError,
    twists: s.twist / (2 * Math.PI),
    hint,
    turns: line / (2 * Math.PI),
  }
}

export function input(s, action) {
  if (action === 'driveUp' && s.phase === 'approach' && s.driveTick === null) s.driveTick = s.tick
  if (s.openTick !== null || s.contactTick !== null) return
  if (s.armstand && s.phase === 'approach' && ['left', 'right', 'centre'].includes(action))
    s.steer = action === 'left' ? 1 : action === 'right' ? -1 : 0
  if (s.twistTarget && s.squareTick === null) {
    if (action === 'twist') {
      s.twisting = true
      if (s.phase === 'flight') s.twistTick ??= s.tick
    }
    if (action === 'square' && s.twisting) squareUp(s, HZ)
    return
  }
  if (action === 'pike' || action === 'tuck') {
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
  s.firstContact = contact.part
  s.contactX = contact.x
  s.contactTick = s.tick
  s.phase = 'entry'
  s.result = impact(s)
  s.impactSpeed = s.sinkSpeed = gravity * time - s.vy
  s.drift = s.vx
  s.spin = s.momentum / flightPose(s).inertia
  recordEntry(s, contact)
  s.entryFold = s.fold
  s.entryArch = s.arch
  s.entryAngle = s.angle
  s.broadside = Math.sin(s.result.error / toDegrees) ** 2
  s.rip =
    contact.part === 'palm' || contact.part === 'fingers'
      ? s.reach * (1 - smooth(Math.hypot(s.result.error, s.result.twistError) / 55))
      : 0
  // An odd half twist leaves the diver facing the opposite way. The
  // somersault keeps its direction in the pool, but the local bend changes.
  if (s.spinSign < 0 && s.rip > 0 && s.openTick !== null) s.save = Math.cos(s.twist) > 0 ? 'knee' : 'pike'
  // Entry speed and the exposed cross-section set the scale of the plume.
  s.splash = (s.impactSpeed / 11) * (0.19 + 0.61 * (1 - s.rip) + 0.48 * s.broadside)
  const trace = entryTrace(s, submerge)
  s.result = { ...s.result, trace, ...scoreDive(s.dive, trace, s.attempt) }
}

// A back or reverse entry carries on rotating backwards. The submerged
// shoulders initiate the swim. The hips follow, then the legs, leaving
// the knees straight until both feet are below the surface. Use the
// actual wet landmarks so a 10 m entry responds sooner than a 3 m one.
function backEntry(s, remaining) {
  const since = (tick) => (tick == null ? 0 : (s.tick - tick) / HZ)
  const pull = s.rip * smooth(since(s.wetAt.shoulder) / 0.28)
  const hips = s.rip * smooth(since(s.wetAt.hip) / 0.17)
  const t = since(s.submergedTick)
  const turn = s.rip * smooth(t / 0.53)
  const extend = smooth((t - 0.16) / 0.34)
  const knee = s.save === 'knee'
  const swim = 1.73 * pull + 1.16 * s.rip * smooth(t / 0.33)

  // Keep integrating the damped spin and add only the angular change
  // from this step's swim. Never snap an inaccurate entry to vertical.
  const rotation = 0.17 * hips + (knee ? 1.41 : 1.7) * turn
  s.angle -= rotation - (s.swimRotation ?? 0)
  s.swimRotation = rotation
  s.scoop = swim
  s.handRoll = 1.52 * pull
  s.elbowFlex = 0.34 * pull * (1 - extend)
  s.fold = s.entryFold * remaining ** 2
  if (knee) {
    s.chinUp = 0.22 * pull * (1 - 0.72 * extend)
    s.arch = s.entryArch * remaining + 0.14 * hips * (1 - extend)
    // Counter the trunk's turn at the hip while the feet follow the hands.
    // Once submerged the heels draw back, then kick out into the glide.
    const kick = s.rip * smooth(t / 0.16) * (1 - 0.94 * extend)
    s.kneeFlex = 1.53 * kick
    const carry = s.angle - s.entryAngle + 1.37 * s.entryArch
    s.thighOffset = (carry + 1.39 * s.arch) * pull * (1 - smooth(t / 0.23)) + 0.48 * kick
  } else {
    // The final half twist leaves the chest on the inside of the turn.
    // Fold at the hips as the arms swim, then lengthen out of the roll.
    s.fold += 0.57 * hips * (1 - 0.93 * extend)
    // Let the legs follow the hands through the same opening before
    // the submerged torso turns away.
    s.thighOffset = -0.22 * hips * (1 - extend)
  }
}

function submerge(s) {
  const elapsed = (s.tick - s.contactTick) / HZ
  const wet = s.immersion
  // Quadratic drag integrated over one short step. The submerged volume
  // also displaces water, reducing the net downward acceleration.
  // A submerged pike presents both the trunk and legs to the flow.
  // Estimate their projected area from half the bend at the hips.
  const folded = s.submergedTick !== null && !s.save ? Math.sin(1.38 * s.fold) ** 2 : 0
  const drag =
    0.118 +
    0.105 * wet +
    0.5 * s.scoop +
    0.55 * folded +
    (1.8 * s.broadside + 0.45 * (1 - s.rip)) * Math.sqrt(wet)
  const speed = (s.sinkSpeed + (gravity * (1 - wet)) / HZ) / (1 + (drag * s.sinkSpeed) / HZ)
  // Redirect the remaining speed along the turn only once the feet are
  // through. The inward roll travels in the opposite direction to forward.
  // A missed entry or a held position gets no assisted turn.
  const under = s.submergedTick === null ? 0 : (s.tick - s.submergedTick) / HZ
  const arc = s.openTick === null ? 0 : s.rip * (s.save ? 1.87 : 2.12) * smooth(under / 0.43)
  const travel = (speed + s.sinkSpeed) / (2 * HZ)
  s.y -= travel * Math.cos(arc)
  s.x -= s.spinSign * s.facing * travel * Math.sin(arc)
  s.sinkSpeed = speed
  s.drift *= Math.exp((-speed * (2.15 + wet)) / HZ)
  s.x += s.drift / HZ

  const remaining = clamp(1 - (elapsed * s.impactSpeed) / 0.92)
  const resistance = 6 + 14 * wet + (31 + 106 * wet) * smooth((wet - 0.24) / 0.22)
  s.spin *= Math.exp(-resistance / HZ)
  s.angle += s.spin / HZ
  if (s.save) {
    backEntry(s, remaining)
  } else {
    // Forward and inward entries fold at the hips. A missed dive keeps
    // the actual impact orientation and a held shape stays closed.
    const curl = s.rip * smooth((-s.y + 0.22) / 2.1)
    // Finish the pike save by lengthening into the glide. Opening the
    // hips slows the roll without reversing its direction.
    const extend = smooth((under - 0.13) / 0.4)
    const fold =
      s.openTick === null ? s.entryFold : s.entryFold * remaining ** 2 + 0.78 * curl * (1 - 0.94 * extend)
    s.angle += Math.cos(s.twist) * (1.01 * Math.max(0, fold - s.fold) + (2.4 * curl) / HZ)
    s.fold = fold
    s.scoop = 1.28 * curl * (1 - 0.86 * extend)
  }
  recordEntry(s, waterContact(s))
  if (elapsed >= 0.8) s.phase = 'done'
}

export function step(s, actions = []) {
  if (s.phase === 'done') return
  for (const action of actions) input(s, action)
  s.tick++
  s.board = displacement(s)
  if (s.phase === 'approach') {
    if (s.armstand) balance(s)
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
  // Only input can open or square up. First contact depends on the
  // current joints, including a tuck, pike, or twist held into the water.
  const pose = shape(s, s.tick, flightPose(s))
  const clearance = s.x < 1.55 ? contactTrace(s, pose).clearance : null
  observeFlight(s, pose, clearance)
  if (clearance) {
    for (const key of ['head', 'hand', 'foot']) clearance[key] = Math.min(clearance[key], s.clearance[key])
    s.clearance = clearance
  }
  // A preliminary pike before twist does not count as the player’s grip.
  if (s.pikeTick !== null) s.peakFold = Math.max(s.peakFold, s.dive.position === 'C' ? s.tuck : s.fold)
  if (s.y > 1.6) return
  const contact = waterContact(s)
  if (contact.depth >= 0) enter(s, contact, time)
}
