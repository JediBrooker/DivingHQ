// A local forward somersault is positive. The facing sign mirrors the entire
// movement about the lip, independently of the direction of rotation.
export function technique(dive) {
  const armstand = dive.group === 6
  const forward = dive.direction === 1
  const reverse = dive.direction === 3
  return {
    facing: forward || reverse ? 1 : -1,
    spinSign: forward || dive.direction === 4 ? 1 : -1,
    origin: armstand ? -Math.PI : 0,
    armstand,
    running: forward || (reverse && dive.height === 3),
    target: Math.PI * dive.halfSomersaults,
    twistTarget: Math.PI * dive.halfTwists,
  }
}

// Compose longitudinal twist, sideways tilt, somersault, and camera yaw.
// Keep angles unwrapped for scoring. Project both sides of the skeleton
// through this same basis for contact tests and drawing.
export function orientation(s, camera = 0) {
  const a = Math.cos(s.angle),
    b = Math.sin(s.angle)
  const c = Math.cos(s.twist || 0),
    d = Math.sin(s.twist || 0)
  const e = Math.cos(s.tilt || 0),
    f = Math.sin(s.tilt || 0)
  const g = Math.cos(camera),
    h = Math.sin(camera)
  return ([x, y, z = 0]) => {
    const side = c * x - d * z
    const depth = d * x + c * z
    const long = e * y - f * depth
    const out = e * depth + f * y
    const across = (s.facing ?? 1) * (a * side - b * long)
    return [g * across + h * out, b * side + a * long, g * out - h * across]
  }
}

export function progress(s, pose) {
  // Unwrap against the long axis, never against the previous display frame.
  const lean = Math.atan2(Math.sin(pose.lean) * Math.cos(s.twist), Math.cos(pose.lean))
  return (s.angle + lean - s.origin) * s.spinSign
}

const settle = 12
// The first part of squaring brings the arms away from the chest. At
// two-thirds of the sweep the tilt has fallen to a quarter of its peak
// and the hands can start reaching for the legs.
export const gripAfterTwist = (2 * settle) / 3
function tiltAt(s, tick) {
  if (s.twistTick === null || tick <= s.launchTick) return 0
  // Allow the diver to clear the support and sweep the arms apart
  // before closing across the chest to generate the twist.
  const delay = s.profile?.twistDelay ?? 10
  const start = Math.max(s.launchTick + delay, s.twistTick)
  const rise = Math.min(1, Math.max(0, (tick - start) / (s.profile ? 18 : 14)))
  const fall = s.squareTick === null ? 1 : Math.max(0, 1 - (tick - s.squareTick) / settle)
  return 0.26 * Math.sin((Math.PI * rise) / 2) ** 2 * Math.sin((Math.PI * fall) / 2) ** 2
}

// Approximate a tilted spinning body. Drawing the arms in reduces axial
// inertia. Squaring the arms takes time and does not undo excess turns.
export function turn(s, tick, hz) {
  s.tilt = tiltAt(s, tick)
  const axial = (s.profile?.axial ?? 0.0115) + 0.012 * (1 - s.tilt / 0.26) + 0.04 * s.fold ** 2
  s.twist += (Math.abs(s.momentum) * Math.sin(s.tilt)) / (axial * hz)
}

export function twistMeter(s, hz) {
  if (!s.twistTarget || s.twistTick === null) return 0
  const projection = { ...s, squareTick: s.tick }
  for (let i = 1; i <= settle; i++) turn(projection, s.tick + i, hz)
  return projection.twist / s.twistTarget
}
