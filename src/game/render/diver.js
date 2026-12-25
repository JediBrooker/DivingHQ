import { clamp } from '../physics.js'
import { approachPose } from '../takeoff.js'

import { boardSpan } from './springboard.js'
import { orientation } from '../rotation.js'
import { body, across } from './character.js'
import { hip, link, flightPose } from '../pose.js'

function segment(c, from, to, path, colours, width) {
  const dx = to[0] - from[0],
    dy = to[1] - from[1]
  c.save()
  c.translate(...from)
  c.rotate(Math.atan2(-dx, dy))
  const shape = new Path2D()
  shape.addPath(path, { a: width, d: Math.hypot(dx, dy) })
  const g = c.createLinearGradient(-width, 0, width, 0)
  const stops = [0, 0.23, 0.59, 0.88]
  colours.forEach((colour, i) => {
    g.addColorStop(stops[i], colour)
    g.addColorStop(stops[i + 1] ?? 1, colour)
  })
  c.lineJoin = 'round'
  c.strokeStyle = '#3c203f'
  c.lineWidth = 0.012
  // Leave the joint ends open so the overlap reads as one continuous limb.
  if (
    path === calf ||
    path === lower ||
    path === foot ||
    path === palmShape ||
    path === fingertips ||
    path === grippingHand
  ) {
    c.save()
    c.beginPath()
    c.rect(-width * 2, path === palmShape || path === fingertips ? 0.001 : 0.012, width * 4, 1)
    c.clip()
    c.stroke(shape)
    c.restore()
  } else c.stroke(shape)
  c.fillStyle = g
  c.fill(shape)
  // Curved planes of light follow the individual muscles as they rotate.
  const detail = contours.get(path)
  if (detail) {
    c.clip(shape)
    c.scale(width, Math.hypot(dx, dy))
    c.fillStyle = '#7f294046'
    c.fill(detail.shadow)
    c.fillStyle = '#fff1bd73'
    c.fill(detail.light)
  }
  c.restore()
}
// Taper the hamstring into the back of the knee and keep the shin straighter
// than the calf. The two silhouettes overlap at the shared knee pivot.
const thigh = new Path2D(
  'M-1.1 0 C-1.12 .33 -.84 .52 -.54 .82 Q-.48 .91 -.51 1 Q-.47 1.1 0 1.1 Q.6 1.1 .6 .98 Q.56 .87 .72 .74 C.87 .56 1.19 .37 1 0 A1.05 .24 0 0 0 -1.1 0Z',
)
const calf = new Path2D(
  'M-.72 -.04 C-.66 .08 -1.18 .16 -1.16 .33 C-1.14 .49 -.49 .67 -.49 .9 L-.5 1.03 Q0 1.1 .43 1 Q.39 .89 .45 .74 Q.58 .41 .77 .16 Q.9 -.09 .21 -.09Z',
)
const upper = new Path2D(
  'M-1.12 .08 Q-1.18 .23 -.95 .37 C-1.17 .62 -.66 .78 -.6 .97 Q-.56 1.13 .42 1.1 Q.48 .93 .65 .79 Q1.04 .57 .88 .39 Q1.33 .12 .8 -.1 Q.31 -.27 -.45 -.18 Q-1.02 -.12 -1.12 .08Z',
)
const lower = new Path2D('M-.71 -.04 Q-1.16 .18 -.84 .47 L-.48 1 Q0 1.1 .44 1 L.65 .58 Q1.39 .18 .58 -.06Z')
const palmShape = new Path2D(
  'M-.64 -.04 Q-.96 .42 -.91 .99 Q-.09 1.24 .74 1.01 Q1.14 1.34 1.12 1.02 Q1.07 .44 .59 -.04Z',
)
const fingertips = new Path2D(
  'M-1 -.1 Q-.97 .62 -.66 1.06 L-.47 1.15 L-.31 1.09 Q.05 1.32 .23 1.16 Q.53 1.19 .55 .99 L.83 .08 L.8 -.11Z',
)
// Side view of the knuckles turning away round the far side of a shin.
// The short thumb stays visible on the near side of the leg.
const grippingHand = new Path2D(
  'M-.59 -.12 Q-1 .26 -.95 .9 Q-.8 1.34 -.44 1.36 L.55 1.33 Q1.06 1.22 .91 .68 L.62 .11 Q.54 -.07 .49 -.12Z',
)
const foot = new Path2D('M-.64 -.09 Q-1.16 .19 -.5 .59 L-.34 .99 Q0 1.13 .38 .99 L.54 .55 Q.47 .2 .59 -.12Z')
// Leave the top of the heel open so the ankle flows into the instep.
// The pivot points are shared with the contact geometry used during the walk.
const sole = new Path2D(
  'M.33 -.24 C-.05 -.24 -.23 -.41 -.58 -.4 Q-.98 -.38 -.9 -.14 Q-.68 .36 -.9 .69 L-.9 1.05 Q-.9 1.16 -.59 1.14 Q-.46 1.1 -.42 .91 L-.24 .75 Q.17 .32 .46 .21',
)
const contours = new Map([
  [
    upper,
    {
      shadow: new Path2D('M-1.16 .11 Q-.67 .46 .52 .29 Q-.04 .46 -.55 .39 Q-.06 .61 -.55 .81 L-1.2 .87Z'),
      light: new Path2D('M-.47 -.07 Q.52 -.25 .9 .13 Q.19 .01 -.47 .09Z M.59 .38 Q.96 .6 .28 .76Z'),
    },
  ],
  [
    lower,
    {
      shadow: new Path2D('M-1.1 .03 Q-.48 .36 -.22 .25 L-.4 .69Z'),
      light: new Path2D('M.32 .09 Q1 .23 .24 .69 Q.46 .34 .32 .09Z'),
    },
  ],
  [
    fingertips,
    {
      shadow: new Path2D('M-.53 .04 L-.2 .96 L-.33 .92Z M.02 .15 L.23 1.03 L.11 1.07Z'),
      light: new Path2D('M.54 .02 L.68 .12 L.42 .79Z'),
    },
  ],
  [
    thigh,
    {
      shadow: new Path2D('M-1.11 .13 Q-.93 .49 -.18 .69 Q-.42 .68 -.34 .89 L-.68 .95Z'),
      light: new Path2D('M.35 .11 Q1.12 .25 .34 .71 Q.72 .38 .35 .11Z M.3 .83 Q.56 .88 .37 .98Z'),
    },
  ],
  [
    calf,
    {
      shadow: new Path2D('M-1.18 .25 Q-.8 .51 .01 .37 Q-.48 .54 -.36 .84 L-.99 .71Z'),
      light: new Path2D('M.41 .15 Q.53 .31 .2 .67 Q.36 .34 .41 .15Z'),
    },
  ],
])
const skin = ['#b75153', '#ec896b', '#ffc39a', '#ffe1bd']
const shade = ['#7c3653', '#ab4554', '#d46858', '#f79876']

function leg(c, angle, kneeBend, toeAngle, palette, walking = false) {
  const knee = link(hip, angle, 0.445)
  const ankle = link(knee, angle + kneeBend, 0.427)
  segment(c, hip, knee, thigh, palette, 0.099)
  segment(c, knee, ankle, calf, palette, 0.069)
  segment(c, ankle, link(ankle, toeAngle, 0.142), walking ? sole : foot, palette, 0.055)
}

function arm(c, shoulder, elbow, wrist, palm, fingers, palette, hold = 0) {
  segment(c, shoulder, elbow, upper, palette, 0.066)
  segment(c, elbow, wrist, lower, palette, 0.052)
  if (hold < 1) {
    segment(c, wrist, palm, palmShape, palette, 0.04)
    segment(c, palm, fingers, fingertips, palette, 0.037)
  }
  if (hold > 0) {
    c.save()
    c.globalAlpha *= hold
    segment(c, wrist, palm, grippingHand, palette, 0.041)
    c.translate(...wrist)
    c.rotate(Math.atan2(wrist[0] - palm[0], palm[1] - wrist[1]))
    c.strokeStyle = '#80393d'
    c.lineWidth = 0.005
    c.lineCap = 'round'
    c.beginPath()
    c.moveTo(0.025, 0.014)
    c.quadraticCurveTo(0.046, 0.037, 0.032, 0.049)
    c.quadraticCurveTo(0.023, 0.056, 0.01, 0.038)
    c.stroke()
    c.restore()
  }
}

// The shoulder moves up towards the ear in the overhead set and settles
// towards the back at rest. Both offsets ease out before board release.
export function approachShoulder(lean, armAngle, extension = 1) {
  const down = Math.cos(armAngle + lean)
  const relaxed = Math.max(0, down) ** 2
  const overhead = clamp((-down - 0.75) / 0.25) ** 2
  const base = link(hip, Math.PI - lean, 0.54 - 0.031 * relaxed)
  const root = link(base, -Math.PI / 2 - lean, 0.033 * relaxed)
  // Keep the deltoid attached to the torso as the joint lifts.
  return { root, joint: link(root, Math.PI - lean, 0.052 * overhead * extension) }
}

export function onBoard(s, { edge, width, scale, support }) {
  const length = Math.min(3.35, (edge - width * 0.07) / scale)
  return approachPose(s, length, boardSpan(support, scale))
}

function approach(c, pose, scale, sway, facing) {
  const { x, y, legs, arms, bend } = pose
  c.translate(scale * x, scale * y)
  c.scale(scale * facing, scale)
  const lean = pose.lean + sway
  const moveArm = (a, palette) => {
    const { root, joint } = approachShoulder(lean, a, pose.extension)
    const projection = pose.armProjection ?? 1
    const elbow = link(joint, a, 0.285 * projection)
    const wrist = link(elbow, a + bend, 0.248 * projection)
    arm(
      c,
      root,
      elbow,
      wrist,
      link(wrist, a + bend, 0.06 * projection),
      link(wrist, a + bend, 0.14 * projection),
      palette,
    )
  }
  moveArm(arms[0], shade)
  leg(c, ...legs[0], shade, legs[0][2] > 0.59)
  leg(c, ...legs[1], skin, legs[1][2] > 0.59)
  body(c, lean, legs[1][0])
  moveArm(arms[1], skin)
}

function twistFlight(c, s, p, camera) {
  const project = orientation(s, camera)
  const point = ([x, y, z]) => project([x - p.centre[0], y - p.centre[1], z])
  const sides = p.sides.map((side) =>
    Object.fromEntries(Object.entries(side).map(([key, value]) => [key, point(value)])),
  )
  const base = point(hip),
    root = point(p.shoulder)
  const dx = root[0] - base[0],
    dy = root[1] - base[1]
  const normal = project([1, 0, 0])
  const front = normal[2]
  const facing = Math.sign(-dy * normal[0] + dx * normal[1]) || 1
  const depth = (side) => side.shoulder[2] + side.elbow[2] + side.wrist[2]
  sides.sort((a, b) => depth(a) - depth(b))
  const arms = (side, colours) =>
    arm(c, side.shoulder, side.elbow, side.wrist, side.palm, side.fingers, colours)
  // When the chest faces us both forearms cross in front of the suit.
  // Half a turn later the back should hide them both.
  if (front <= 0.68) arms(sides[0], shade)
  if (front < -0.68) arms(sides[1], skin)
  for (const side of sides) {
    const colours = side === sides[0] ? shade : skin
    segment(c, side.hip, side.knee, thigh, colours, 0.099 - 0.019 * Math.abs(front))
    segment(c, side.knee, side.ankle, calf, colours, 0.069)
    segment(c, side.ankle, side.toes, foot, colours, 0.055)
  }
  c.save()
  c.translate(base[0], base[1])
  c.rotate(Math.atan2(dx, -dy))
  c.scale(facing, Math.hypot(dx, dy) / 0.54)
  if (Math.abs(front) > 0.68) across(c, front > 0)
  else body(c, 0, p.lean + p.legAngle, p.neck)
  c.restore()
  if (front > 0.68) arms(sides[0], shade)
  if (front >= -0.68) arms(sides[1], skin)
}

function flight(c, s, scale, camera) {
  const p = flightPose(s)
  const { lean, legAngle, kneeBend, centre, shoulder, elbow, wrist, palm, fingers, neck } = p
  c.translate(s.x * scale, -s.y * scale)
  c.scale(scale, scale)
  if (s.twistTarget) return twistFlight(c, s, p, camera)
  c.scale(s.facing, 1)
  c.rotate(s.angle)
  c.translate(-centre[0], -centre[1])
  leg(c, legAngle, kneeBend, p.footAngle, skin)
  c.save()
  c.rotate(lean)
  c.scale(1, p.trunk / 0.54)
  body(c, 0, legAngle + lean, neck)
  c.restore()
  arm(c, shoulder, elbow, wrist, palm, fingers, skin, p.hold)
}

export function drawDiver(c, s, layout, clock) {
  const { edge, water, scale, camera } = layout
  c.save()
  c.translate(edge, water)
  if (layout.pose?.supported) {
    flight(c, layout.pose.supported, scale, 0)
  } else if (s.phase === 'approach') {
    c.translate(0, -s.height * scale)
    approach(c, layout.pose, scale, s.tick === 0 ? 0.013 * Math.sin(clock * 2.5) : 0, s.facing)
  } else {
    if (s.phase === 'flight') flight(c, s, scale, camera)
    else {
      // Only the part below the surface is muted by the water.
      c.save()
      c.beginPath()
      c.rect(-edge, -water, layout.width, water)
      c.clip()
      flight(c, s, scale, camera)
      c.restore()
      c.beginPath()
      c.rect(-edge, 0, layout.width, layout.height - water + 4 * scale)
      c.clip()
      c.globalAlpha = 0.78 * clamp((s.y + 5.1) / 4.8)
      flight(c, s, scale, camera)
    }
  }
  c.restore()
}
