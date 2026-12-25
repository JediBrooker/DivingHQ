import { HZ } from '../physics.js'

// A fixed spray seen head-on from the side of the pool. Its footprint is centred on a
// typical entry for the chosen approach and stays there even if the player misses the dive.
export function spray(c, s, { edge, water, scale, width }, time, closeUp) {
  const landing = edge + (s.dive.direction === 2 && !s.armstand ? 2.95 : 2.71) * scale
  const unit = closeUp ? 0.82 * scale : Math.min(width * 0.147, Math.max(64, scale))
  c.save()
  if (closeUp) c.globalAlpha *= 0.58
  if (s.contactTick !== null) c.globalAlpha *= 1 - 0.85 * s.immersion
  c.translate(landing, water)
  c.scale(unit, unit)
  c.lineCap = 'round'
  const ellipse = (x, y, w, h) => {
    c.beginPath()
    c.ellipse(x, y, w, h, 0, 0, 2 * Math.PI)
  }
  const noise = (n) => Math.sin(n * 13.51) * 0.5 + 0.5

  const reflection = c.createRadialGradient(0, 0, 0.14, 0, 0, 1.5)
  reflection.addColorStop(0, '#045581ae')
  reflection.addColorStop(0.6, '#008fa19c')
  reflection.addColorStop(1, '#038eb400')
  c.save()
  c.scale(1, 0.085)
  c.fillStyle = reflection
  ellipse(0, 0, 1.5, 1.5)
  c.fill()
  c.restore()
  // Spray travels across the pool towards the camera. The droplets
  // falling either side of the centre have no net horizontal drift.
  for (let i = 0; i < 92; i++) {
    const t = (time * (1.35 + noise(i) * 0.62) + i * 0.618) % 1
    const dx = (noise(37 * i + 15) - 0.5) * 1.17
    const x = dx * (0.35 + 0.65 * t)
    const y = -0.048 - (0.06 + 0.27 * noise(i * 12 + 3)) * (1 - t * t) + 0.052 * t
    c.strokeStyle = i % 4 ? '#ebffffb5' : '#a2faffd9'
    c.lineWidth = 0.009 + 0.012 * noise(i + 5)
    c.beginPath()
    c.moveTo(x, y)
    c.lineTo(x + dx * 0.032, y + 0.008 + 0.034 * t)
    c.stroke()
  }
  // Short-lived foam, glints, and widening ripples define the waterline.
  for (let i = 0; i < 5; i++) {
    const age = (i / 5 + time * 0.79) % 1
    c.strokeStyle = 'rgba(216,255,255,' + 0.8 * (1 - age) + ')'
    c.lineWidth = 0.012 + 0.016 * (1 - age)
    ellipse(0, 0, 0.42 + age * 0.77, 0.017 + 0.043 * age)
    c.stroke()
  }
  for (let i = 0; i < 100; i++) {
    const age = (i * 0.631 + time * (1.8 + noise(i) * 1.5)) % 1
    const x = (noise(i + 12) - 0.5) * (0.88 + age * 0.56)
    const y = 0.052 * (noise(i * 15) - 0.5) - age * (1 - age) * noise(i * 8) * 0.4
    c.fillStyle = i % 3 ? '#f5ffffed' : '#98f9ffb8'
    ellipse(x, y, 0.012 + 0.026 * age, 0.008 + 0.014 * (1 - age))
    c.fill()
  }
  c.restore()
}

// Side view in metres. Anchor the disturbance to the actual point of
// contact, even for a poor dive that misses the pool's fixed spray.
export function entryWater(c, s, { edge, water, scale }, time) {
  const { splash, immersion, impactSpeed } = s
  const radius = 0.075 + splash * 0.22
  const trail = Math.max(0, 1.1 - s.y)
  const noise = (i) => 0.5 + 0.5 * Math.sin(78.233 * i)
  c.save()
  c.translate(edge + s.contactX * scale, water)
  c.scale(scale, scale)
  c.lineCap = 'round'

  // Air drawn below the surface initially follows the hands. The neck
  // closes behind the feet and the separated bubbles spread and rise.
  const depth = Math.min(2.7, trail, time * impactSpeed)
  const neck = 1 - immersion ** 3
  const gap = radius * neck
  if (depth > 0) {
    const air = c.createLinearGradient(0, 0, 0, depth)
    air.addColorStop(0, '#edffffa6')
    air.addColorStop(0.38, '#a0f8ff68')
    air.addColorStop(1, '#5fc4e500')
    c.globalAlpha = neck
    c.fillStyle = air
    c.beginPath()
    c.moveTo(-gap, 0)
    c.bezierCurveTo(0, depth * 0.3, -radius, depth * 0.8, 0, depth)
    c.bezierCurveTo(2 * radius, depth * 0.78, radius, depth * 0.22, gap, 0)
    c.fill()
    c.globalAlpha = 1
    for (let i = 0; i < 100; i++) {
      const t = time - noise(i + 3) * 0.26
      if (t < 0) continue
      const f = noise(i + 23)
      const y = depth * f - t * t * (0.25 + f)
      if (y < 0) continue
      const x = radius * (0.8 + 0.8 * f + 2.8 * t) * Math.sin(i * 1.74 + 0.85 * t) + (s.x - s.contactX) * f
      c.beginPath()
      c.fillStyle = i % 3 ? '#d2feff9e' : '#ffffffd0'
      c.arc(x, y, (0.008 + 0.023 * noise(i + 18)) * (1 - t), 0, Math.PI * 2)
      c.fill()
    }
  }

  // A short crown at hand contact, then a second pulse as the cavity
  // collapses. Droplets fall back under gravity. All variation is seeded
  // by particle index so a backwards scrub gives the same water.
  const closure = s.submergedTick === null ? Infinity : (s.submergedTick - s.contactTick) / HZ
  for (let i = 0; i < 105; i++) {
    const delay = i % 3 === 0 ? closure : 0
    const t = time - delay - 0.12 * noise(i + 1)
    if (t < 0) continue
    const speed = (0.7 + 2.65 * splash) * (0.45 + 0.65 * noise(i + 2))
    const y = t * (4.905 * t - speed)
    if (y > 0) continue
    const x = (i % 2 ? 1 : -1) * (radius * noise(i + 14) + t * (0.32 + noise(i + 13)) * (0.6 + splash))
    c.fillStyle = i % 3 ? '#efffffdd' : '#a3e9ffbb'
    c.beginPath()
    c.ellipse(
      x,
      y,
      0.008 + 0.012 * noise(i + 8),
      0.014 + 0.019 * noise(i + 24),
      Math.sin(i) * 0.8,
      0,
      Math.PI * 2,
    )
    c.fill()
  }
  for (const delay of [0, 0.07, closure]) {
    const t = time - delay
    if (t < 0) continue
    const r = radius + 1.32 * t
    c.strokeStyle = '#ebffff'
    c.globalAlpha = (1 - t) ** 2
    c.lineWidth = 0.012 + 0.014 * (1 - t)
    c.beginPath()
    c.ellipse(0, 0, r, 0.065 * r, 0, 0, Math.PI * 2)
    c.stroke()
  }
  c.restore()
}
