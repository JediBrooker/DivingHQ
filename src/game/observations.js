// Observations for the game panel. These thresholds describe how the
// simulated observers recognise a movement. Part Four specifies no
// somersault angle cut-off, minimum hold time, or safe distance in metres.
import { flightPose } from './pose.js'
import { orientation } from './rotation.js'

export const observationModel = {
  version: 1,
  clearNumberError: 150,
  steadyTicks: 36,
  heldTicks: 7,
  clearFold: 0.72,
  straightKnee: 0.2,
}

export function launchTrace(s) {
  // The authored runs have a one-foot hurdle and a simultaneous two-foot
  // release. A board oscillation alone is never evidence of another jump.
  const balance = s.armstand ? Math.max(0, 1 - s.steadyTicks / observationModel.steadyTicks) : 0
  return {
    launchTick: s.tick,
    running: s.running,
    hurdleFeet: s.running ? 1 : null,
    hurdleTick: s.plan.walkTicks,
    simultaneous: !s.armstand,
    balanceFault: balance,
    balanceTick: s.launchTick - s.plan.throwTicks - 1,
    // Lost vertical impulse is observable. Do not also charge a sway that
    // already received the armstand balance deduction.
    launchFault: Math.max(0, 1 - s.quality - 0.045 - balance),
    supportedTwist: Math.min(1, Math.abs(s.twist) / 0.5),
    shapeTick: s.tick,
    peak: 0,
    held: 0,
    bent: 0,
    straight: 0,
    grip: 0,
    toeFault: 0,
  }
}

export function observeFlight(s, pose, clearance) {
  const t = { ...s.observations }
  if (clearance) {
    if (clearance.head < s.clearance.head) t.headTick = s.tick
    if (clearance.hand < 0) t.handContactTick ??= s.tick
    if (clearance.foot < 0) t.footContactTick ??= s.tick
  }
  // Observe the held shape, excluding the set and the deliberate kick-out.
  // The initial pike on a forward twisting dive is visible to the judges.
  if (s.openTick === null && s.tick - s.launchTick > 12) {
    const folding = s.pikeTick !== null || (s.profile?.unfold && s.tick - s.launchTick <= s.profile.unfold)
    const depth = folding ? s.fold : 0
    if (depth > t.peak) {
      t.peak = depth
      t.shapeTick = s.tick
    }
    if (depth >= observationModel.clearFold) {
      t.held++
      if (Math.abs(pose.kneeBend) > 1.7) t.bent++
      if (Math.abs(pose.kneeBend) < observationModel.straightKnee) t.straight++
      t.grip = Math.max(t.grip, pose.hold)
      t.toeFault = Math.max(t.toeFault, Math.abs(s.ankleFlex ?? 0))
    }
  }
  s.observations = t
}

export function classifyShape(t, dive) {
  const { position, halfTwists } = dive
  if (position === 'D') return { shapeFault: t.toeFault }
  const clear = t.held >= observationModel.heldTicks
  if (clear && t.bent >= 0.85 * t.held && t.grip > 0.75) return { position: 'C', shapeFault: t.toeFault }
  if (clear && t.straight >= 0.9 * t.held) return { position: 'B', shapeFault: t.toeFault }
  if (!halfTwists && t.peak < 0.15) return { position: 'A' }
  if (halfTwists && !clear) return { unclearShape: 1 }
  if (t.bent && t.straight) return { partialShape: 0.65 }
  return { shapeFault: Math.max(0.25, 1 - t.peak, position === 'C' ? 1 - t.grip : 0, t.toeFault) }
}

function arms(s) {
  const p = flightPose(s)
  const sides = p.sides ?? [p, p]
  // Compare each hand with the head along the diver's own trunk. An
  // oblique entry alone does not imply the arms were held down.
  const above = sides.filter(
    (side) =>
      (side.wrist[0] - p.head[0]) * Math.sin(p.lean) - (side.wrist[1] - p.head[1]) * Math.cos(p.lean) > 0,
  ).length
  return { armsBelow: 2 - above, armsAbove: above, armFault: Math.max(0, 1 - s.reach - 0.025) }
}

// Inputs end at first contact. Run the same deterministic waterline solver
// on a copy so the replay can show the final verdict at impact. Only the
// joints passing through the surface are observed. Stop at full immersion.
export function entryTrace(s, submerge) {
  const t = s.observations
  const { error, twistError } = s.result
  const trace = {
    ...t,
    ...classifyShape(t, s.dive),
    ...arms(s),
    contactTick: s.tick,
    error,
    twistError,
    splash: s.splash,
    headClearance: s.clearance.head,
    model: observationModel.version,
  }
  if (Math.abs(error) >= observationModel.clearNumberError) trace.differentNumber = true
  const contactPose = flightPose(s)
  trace.entryBend = Math.abs(contactPose.lean + contactPose.legAngle) / 2.76
  trace.hipTick = s.tick
  const f = { ...s }
  while (true) {
    // Judge the visible hip line just before the hips disappear. A
    // normal underwater save must never be mistaken for a broken entry.
    if (f.wetAt.hip === f.tick) {
      const p = flightPose(f)
      const bend = Math.abs(p.lean + p.legAngle) / 2.76
      if (bend > trace.entryBend) {
        trace.hipTick = f.tick
        trace.entryBend = bend
      }
    }
    if (f.wetAt.toes === f.tick || f.wetAt.ankle === f.tick) {
      const p = flightPose(f)
      const joint = f.wetAt.toes === f.tick ? p.toes : p.ankle
      const [dx] = orientation(f)([joint[0] - p.centre[0], joint[1] - p.centre[1]])
      const offset = Math.abs(f.x + dx - f.contactX)
      if (trace.footOffset == null || offset > trace.footOffset) {
        trace.footOffset = offset
        trace.footTick = f.tick
      }
      trace.feetFault = Math.abs(f.ankleFlex ?? 0)
    }
    if (f.submergedTick != null || f.phase === 'done') break
    f.tick++
    submerge(f)
  }
  trace.wetAt = f.wetAt
  trace.endTick = f.tick
  return trace
}
