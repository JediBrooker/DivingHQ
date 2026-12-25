import { HZ, smooth } from '../physics.js'
import { springboard } from './springboard.js'
import { spray, entryWater } from './spray.js'
import { paintArena, waterline } from './arena.js'
import { drawDiver, onBoard } from './diver.js'
import { platformRunLength } from '../takeoff.js'

function apparatus(c, s, { edge, water, scale, width, support }) {
  const spring = s.height === 3
  const lip = water - s.height * scale
  c.save()
  c.translate(edge, lip)
  function line(col, size, ...points) {
    c.beginPath()
    for (let i = 0; i < points.length; i += 2) c.lineTo(points[i], points[i + 1])
    c.lineWidth = size
    c.strokeStyle = col
    c.stroke()
  }
  const top = spring ? 0.44 * scale : 0
  c.fillStyle = '#153c5d'
  c.fillRect(-edge, top, edge + support, 0.48 * scale)
  c.fillStyle = '#7498b0'
  c.fillRect(-edge, top, edge + support, 0.32 * scale)
  c.fillStyle = '#e9f6fc'
  c.fillRect(-edge, top, edge + support, 0.09 * scale)
  c.fillStyle = '#264968'
  c.fillRect(-edge, top + 0.46 * scale, Math.max(0, edge + support - 1.6 * scale), water - top)
  const x = support - 1.6 * scale
  line('#467090', 0.22 * scale, support - 0.2 * scale, top + 0.45 * scale, x, top + 1.98 * scale)
  line('#c6dce5', 0.09 * scale, support - 0.15 * scale, top + 0.45 * scale, x, top + 2 * scale)
  for (let i = 0; i < 4; i++) {
    c.fillStyle = '#a1c2d1'
    c.fillRect(x - (0.08 + i * 0.75) * scale, top + 0.46 * scale, 0.08 * scale, water)
  }
  // Rails sit behind the start of the run.
  const rail = spring ? Math.max(-4.38 * scale, -0.81 * edge) : Math.max(-edge * 0.83, -4.9 * scale)
  c.lineCap = 'round'
  for (const [colour, size, offset] of [
    ['#335274', 0.085, 0],
    ['#e4f0f2', 0.052, -0.02],
  ]) {
    const y = offset * scale
    for (let a = rail; a > -edge; a -= scale * 1.5)
      line(colour, size * scale, a + y, -1.12 * scale, a + y, top)
    for (const h of [0.6, 1.12]) line(colour, size * scale, -edge, -h * scale + y, rail, -h * scale + y)
  }
  if (spring) {
    springboard(c, s, support, scale)
  } else {
    c.fillStyle = '#294c6e'
    c.fillRect(-edge, 0, edge, 0.36 * scale)
    c.fillStyle = '#e6edf2'
    c.fillRect(-edge, 0, edge, 0.19 * scale)
    c.fillStyle = '#64d3d8'
    c.fillRect(-edge, -0.04 * scale, edge, 0.075 * scale)
  }
  const size = Math.max(11, scale * 0.21)
  c.font = 'bold ' + size + 'px system-ui'
  c.textAlign = 'right'
  if (spring && scale > 48 && edge + support > 45) {
    c.fillStyle = '#102e4b'
    c.fillText('3 m', support - 0.14 * scale, top + 0.286 * scale)
  } else if (!spring && edge > 60) {
    c.fillStyle = '#153c5d'
    c.fillRect(-size * 4, 0, size * 4, size * 1.65)
    c.fillStyle = '#e9f6fc'
    c.fillText('10 m', -size * 0.65, size * 1.19)
  }
  c.restore()
  // Height datum at the side of the pool.
  if (width > 690) {
    c.save()
    c.setLineDash([3, 6])
    c.strokeStyle = '#f5ffffbc'
    c.beginPath()
    c.moveTo(width - 35, lip)
    c.lineTo(width - 35, water)
    c.stroke()
    c.fillStyle = '#f5ffff'
    c.fillRect(width - 50, lip, 30, 2)
    c.fillRect(width - 50, water, 30, 2)
    c.restore()
  }
}

function surface(c, s, layout, clock) {
  const { scale, edge, water, width: w, height: h, support } = layout
  const wall = Math.max(0, edge + support - 1.6 * scale)
  for (let i = 0; i < 50; i++) {
    const a = wall + 9 + ((i * 431.1) % (w - wall)) + 8 * Math.sin(i + clock)
    const b = water + ((i * 63.4) % Math.min(16, h - water))
    c.fillStyle = i % 3 ? '#c0ffff91' : '#0897bc63'
    c.fillRect(a, b, 17 + 10 * Math.sin(clock * 2 + i), 1.6)
  }
  if (s.contactTick !== null) entryWater(c, s, layout, (s.tick - s.contactTick) / HZ)
}

// Ease the close-up to a stop just below the waterline. Keep following
// the diver through impact instead of stopping the camera in a single tick.
function followHeight(y) {
  if (y >= 1.25) return y
  return -2.1 + Math.max(0, y + 5.45) ** 2 / 13.4
}

export function createScene(canvas, seed) {
  const ctx = canvas.getContext('2d')
  if (!ctx || ctx.isContextLost?.()) return null
  const plate = document.createElement('canvas')
  const bg = plate.getContext('2d')
  if (!bg || bg.isContextLost?.()) return null
  let width, height, ratio
  let pixelLimit = 2
  let slowFrames = 0
  function resize() {
    const density = Math.min(window.devicePixelRatio || 1, pixelLimit)
    if (width === canvas.clientWidth && height === canvas.clientHeight && ratio === density) return
    width = canvas.clientWidth
    height = canvas.clientHeight
    ratio = density
    canvas.width = plate.width = Math.round(width * ratio)
    canvas.height = plate.height = Math.round(height * ratio)
    if (!width || !height) return
    bg.scale(ratio, ratio)
    paintArena(bg, width, height, seed)
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  }
  resize()
  return {
    resize,
    // At sustained rates below 40 fps spend fewer pixels on the pool.
    // Stay at this resolution to avoid cycling between quality levels.
    // Resizing never changes the world scale, input clock, or physics.
    trackFrame(seconds) {
      if (ratio <= 1) return
      slowFrames = seconds > 1 / 40 ? slowFrames + 1 : Math.max(0, slowFrames - 1)
      if (slowFrames >= 20) {
        pixelLimit = 1
        resize()
      }
    },
    draw(s, clock, closeUp, orbit = false, standingView = false) {
      if (!width || !height) return
      const water = height * waterline
      const scale = Math.min(
        height * (s.height === 3 ? 0.111 : 0.052),
        width * (s.height === 3 ? 0.115 : 0.099),
      )
      // Leave room for the full approach even on narrow screens.
      const margin = s.height === 10 ? platformRunLength * scale + width * 0.07 : 0
      const edge = Math.max(margin, Math.min(width * 0.46, width * 0.35 + scale * 2.55))
      const support =
        s.height === 3 ? Math.max(-2.08 * scale, -edge * 0.42) : Math.min(-0.7 * scale, -edge * 0.19)
      const camera =
        orbit && s.twistTarget
          ? 0.85 * smooth((s.tick - s.launchTick) / 20) * smooth((s.entryTick - s.tick) / 30)
          : 0
      const layout = { width, height, edge, water, scale, support, camera }
      const pose = (layout.pose = s.phase === 'approach' ? onBoard(s, layout) : null)
      ctx.save()
      if (closeUp) {
        // Follow the mass centre rather than a rotating limb. Keep the
        // original pool edges in frame when the camera reaches a boundary.
        const zoom = Math.min(height * 0.235, width * 0.295) / scale
        const x = edge + scale * (pose ? pose.x + s.facing * 0.18 * Math.sin(pose.lean) : s.x)
        // Let the hips move against a steady board during the walk. Ease
        // into vertical tracking as the hurdle begins.
        const follow = smooth((s.tick - s.plan.walkTicks + 44) / 44)
        const level = pose
          ? s.height + 0.9 + follow * (-pose.y - 0.9 - 0.08 * Math.sin(pose.lean))
          : followHeight(s.y)
        const y = water - scale * level
        const offset = (p, size) => Math.min(0, Math.max(size * (1 - zoom), size / 2 - p * zoom))
        ctx.translate(offset(x, width), Math.min(0, height / 2 - y * zoom))
        ctx.scale(zoom, zoom)
      }
      // Keep the lip fixed throughout a standing dip. A camera following
      // the hips would hide the moment they change direction. Ease back
      // to the full pool only once the feet have left the support.
      if (standingView && !closeUp) {
        const focus = 1 - smooth((s.tick - s.launchTick) / (0.58 * HZ))
        const zoom = Math.max(1, Math.min(height * 0.14, width * 0.21) / scale)
        const lip = water - scale * s.height
        ctx.translate(edge * (1 - zoom) * focus, Math.min(0, height * 0.51 - lip * zoom) * focus)
        const factor = 1 + (zoom - 1) * focus
        ctx.scale(factor, factor)
      }
      ctx.drawImage(plate, 0, 0, width, height)
      if (closeUp) {
        // The shallow crop of the 3 m arena ends above the underwater turn.
        ctx.fillStyle = '#063a6f'
        ctx.fillRect(0, height - 0.5, width, scale * 4)
        ctx.fillStyle = '#2074a847'
        ctx.fillRect(0, 0, width, height + scale * 4)
      }
      apparatus(ctx, s, layout)
      spray(ctx, s, layout, clock, closeUp)
      drawDiver(ctx, s, layout, clock)
      surface(ctx, s, layout, clock)
      ctx.restore()
    },
  }
}
