// Sample the same landmarks as the diver renderer to track clearance,
// the sequence of entry, and how much of the body is underwater.
import { orientation } from './rotation.js'

export const fingertipRadius = 0.016
const radii = {
  hip: 0.115,
  head: 0.145,
  shoulder: 0.07,
  elbow: 0.045,
  wrist: 0.035,
  palm: 0.015,
  fingers: fingertipRadius,
  knee: 0.06,
  ankle: 0.04,
  toes: 0.01,
}

// Distances to the water and the actual corner of the board/platform.
// Both hands, both feet, and the head are sampled even in a tilted twist.
export function contactTrace(s, pose) {
  const rotate = orientation(s)
  let depth = -Infinity,
    top = Infinity,
    x,
    part
  const wet = []
  const clearance = { head: Infinity, hand: Infinity, foot: Infinity }
  for (const joint in radii) {
    const radius = radii[joint]
    const sides = pose.sides && joint !== 'head' ? pose.sides : [pose]
    for (const side of sides) {
      const [u, v, w] = side[joint]
      const [dx, dy] = rotate([u - pose.centre[0], v - pose.centre[1], w])
      const submersion = dy + radius - s.y
      const px = s.x + dx
      if (submersion >= 0) wet.push(joint)
      const key =
        joint === 'head'
          ? 'head'
          : joint === 'palm' || joint === 'fingers'
            ? 'hand'
            : joint === 'toes' || joint === 'ankle'
              ? 'foot'
              : null
      if (key && s.height) {
        const above = s.y - dy - s.height - s.board
        const distance = Math.hypot(Math.max(0, px), Math.max(0, above)) - radius
        clearance[key] = Math.min(clearance[key], distance)
      }
      top = Math.min(top, submersion - 2 * radius)
      if (submersion > depth) {
        depth = submersion
        x = px
        part = joint
      }
    }
  }
  const immersion = Math.max(0, Math.min(1, depth / (depth - top)))
  return { depth, x, part, immersion, wet, clearance }
}

// Frames are kept for scrubbing. Never mutate an earlier frame's trace.
export function recordEntry(s, contact) {
  s.immersion = contact.immersion
  const newlyWet = [...new Set(contact.wet)].filter((part) => !(part in s.wetAt))
  if (newlyWet.length) s.wetAt = { ...s.wetAt, ...Object.fromEntries(newlyWet.map((part) => [part, s.tick])) }
  if (s.immersion === 1 && s.submergedTick === null) s.submergedTick = s.tick
}
