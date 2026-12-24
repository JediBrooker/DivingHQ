// The grandstand, sky and pool deck are painted once per viewport size.
// Distances in this layer use a 1000-unit vertical design grid.
// Surface level in the same elevation as the boards and the diver.
export const waterline = 0.801
export function paintArena(c, width, height, seed) {
  const w = (width / height) * 1000
  c.save()
  c.scale(height / 1000, height / 1000)
  function rand() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  function gradient(y, end, ...cols) {
    const g = c.createLinearGradient(0, y, 0, end)
    cols.forEach((col, i) => g.addColorStop(i / (cols.length - 1), col))
    return g
  }
  function rect(col, x, y, a, b) {
    c.fillStyle = col
    c.fillRect(x, y, a, b)
  }
  function poly(col, ...points) {
    c.fillStyle = col
    c.beginPath()
    for (let i = 0; i < points.length; i += 2) c.lineTo(points[i], points[i + 1])
    c.closePath()
    c.fill()
  }
  function dot(col, x, y, r) {
    c.fillStyle = col
    c.beginPath()
    c.arc(x, y, r, 0, Math.PI * 2)
    c.fill()
  }
  rect(gradient(0, 640, '#1879d0', '#64c7f0', '#b9edfa', '#fff6d2'), 0, 0, w, 800)
  const sun = c.createRadialGradient(w * 0.755, 220, 10, w * 0.755, 220, 297)
  sun.addColorStop(0, '#fffceb')
  sun.addColorStop(0.13, '#fffdeca6')
  sun.addColorStop(0.65, '#ffefc22a')
  sun.addColorStop(1, '#fff0c100')
  rect(sun, 0, 0, w, 700)
  dot('#ffffed', w * 0.755, 220, 37)
  // Stacked cumulus shapes and long wind streaks above the headland.
  for (const [x, y, r] of [
    [0.02, 284, 109],
    [0.16, 327, 64],
    [0.34, 422, 51],
    [0.64, 365, 43],
    [0.86, 333, 84],
    [0.99, 293, 121],
  ]) {
    c.save()
    c.translate(w * x, y)
    c.scale(r, r)
    c.fillStyle = gradient(-1, 0.17, '#fffcf0', '#ffffffdd', '#d7f3ff9c')
    c.fill(
      new Path2D(
        'M-2.9 .12 Q-2.6 -.06 -1.72 -.06 Q-1.5 -.5 -1.01 -.42 C-.88 -.88 -.2 -1.14 .1 -.66 Q.57 -.7 .75 -.24 Q1.38 -.34 1.43 -.04 Q2.1 -.02 2.5 .11Z',
      ),
    )
    c.restore()
  }
  for (let i = 0; i < 28; i++) {
    const x = w * rand(),
      y = 110 + rand() * 328
    poly('#ffffff56', x, y, x + 64 + rand() * 242, y - 14 * rand(), x + 30, y + 2)
  }
  for (let layer = 0; layer < 3; layer++) {
    let lastY = 620
    for (let x = -25; x <= w + 25; x += 23) {
      const a = x / w
      const y =
        500 +
        layer * 48 -
        55 * Math.sin(a * 15 + layer * 0.9) -
        52 * Math.sin(a * 8 + layer) -
        22 * Math.sin(a * 27) +
        (rand() - 0.5) * 24
      poly(['#8bcbe1', '#68b4d4', '#448eae'][layer], x - 24, lastY, x, y, x, 665, x - 24, 665)
      lastY = y
    }
  }
  // Distant waterfront buildings.
  for (let x = 0; x < w; x += 15) {
    const n = rand(),
      y = 615 - 78 * n,
      a = 11 + rand() * 22
    rect(n > 0.56 ? '#b8dfdf' : '#83bccb', x, y, a, 640 - y)
    rect('#eef5e1', x, y, a * 0.66, 640 - y)
    for (let j = y + 4; j < 628; j += 7) rect('#8bbac4', x + 1, j, a * 0.52, 3)
  }
  for (let x = 0; x < w; x += 7)
    dot(rand() > 0.53 ? '#32828c' : '#398c8d', x, 610 + rand() * 19, 9 + rand() * 12)
  // Keep the left floodlight clear of the diver on narrow screens.
  const masts = w < 1160 ? [0.68, 0.955] : [0.09, 0.68, 0.955]
  for (const position of masts) {
    const x = w * position
    const top = position === 0.955 ? 248 : 380
    poly('#658eab', x - 6, 625, x - 2, top, x + 2, top, x + 6, 625)
    rect('#eff9f6', x - 2, top, 2, 630 - top)
    rect('#32607e', x - 32, top - 24, 64, 30)
    for (let i = 0; i < 7; i++)
      for (let j = 0; j < 3; j++) dot('#fffeeb', x - 27 + 9 * i, top - 19 + j * 9, 3.6)
  }
  // The edge of a cantilevered roof frames each side.
  function stands(right) {
    c.save()
    if (right) {
      c.translate(w, 0)
      c.scale(-1, 1)
    }
    const length = right ? w * 0.29 : w * 0.145
    const canopy = right ? 0 : 92
    const a = length
    poly('#38678e', 0, 324 + canopy, a, 446 + canopy, a, 680, 0, 688)
    for (let i = 0; i < 8; i++) {
      const x = (i * a) / 8
      poly('#275471', x, 330 + canopy + i * 15, x + 8, 330 + canopy + i * 15, x + 22, 635, x + 8, 635)
      rect('#a1c3d5', x, 335 + canopy + i * 15, 3, 245)
    }
    poly('#1b4b73', 0, 245 + canopy, a + 18, 430 + canopy, a, 464 + canopy, 0, 368 + canopy)
    for (let i = 0; i < 12; i++) {
      const x = (i * a) / 12
      poly(
        '#437a9a',
        x,
        280 + canopy + i * 13,
        x + 8,
        279 + canopy + i * 13,
        x - 43,
        365 + canopy + i * 8,
        x - 55,
        364 + canopy + i * 8,
      )
      dot('#fff8d1', x, 339 + canopy + i * 8.9, 3.8)
    }
    poly('#f0f8ee', 0, 219 + canopy, a + 33, 416 + canopy, a, 444 + canopy, 0, 310 + canopy)
    poly('#99c8d9', 0, 279 + canopy, a + 33, 416 + canopy, a, 444 + canopy, 0, 310 + canopy)
    poly('#fefbda', 0, 219 + canopy, a + 33, 416 + canopy, a + 25, 423 + canopy, 0, 238 + canopy)
    c.restore()
  }
  stands(false)
  stands(true)
  const curve = (x) => ((x / w - 0.48) * 2) ** 2
  // Flags, railings, rows of spectators, and stairwells.
  const flags = [
    ['#047a74', '#fff', '#ff685b'],
    ['#2255ad', '#fff', '#ff5a53'],
    ['#efeae4', '#e24d50', '#efeae4'],
    ['#078785', '#ffd351', '#139f72'],
    ['#f45650', '#ffd353', '#f45650'],
    ['#327ec8', '#fff', '#327ec8'],
  ]
  for (let x = 23, i = 0; x < w; x += 69, i++) {
    const y = 558 - 130 * curve(x)
    rect('#d5ecf0', x, y, 2, 91)
    flags[i % flags.length].forEach((col, j) => {
      const t = y + j * 6
      poly(col, x + 2, t, x + 18, t + 2, x + 34, t - 1, x + 32, t + 5, x + 18, t + 8, x + 2, t + 6)
    })
  }
  const shirts = ['#d9f6ff', '#fff1c6', '#fa6951', '#237fcc', '#14457b', '#22d3db', '#ffd166', '#89b3d3']
  for (let x = 0; x < w; x += 6) {
    const top = 608 - 118 * curve(x)
    rect('#215985', x, top, 7, 732 - top)
    rect('#e5f7ee', x, top, 7, 5)
    for (let y = top + 10; y < 696; y += 10) {
      const stair = (x + 6) % 162 < 15
      rect(stair ? '#7199b3' : '#417da0', x, y, 7, 2.5)
      if (stair || rand() < 0.21) continue
      const xx = x + rand() * 3,
        yy = y + rand() * 4
      dot(shirts[Math.floor(rand() * shirts.length)], xx, yy, 3.1)
      dot(rand() < 0.5 ? '#344767' : '#edbc94', xx, yy - 3.6, 1.85)
    }
  }
  rect('#8aabbc', 0, 692, w, 20)
  for (let x = 0; x < w; x += 30) rect('#def4f4', x, 675, 2, 34)
  rect('#def4f4', 0, 675, w, 1.5)
  rect('#effcff', 0, 697, w, 6)
  rect(gradient(703, 760, '#0789b2', '#036992'), 0, 703, w, 55)
  for (let x = 0; x < w; x += 280) {
    for (let j = 0; j < 4; j++)
      poly(
        j % 2 ? '#0fa8bd' : '#17c8cb',
        x + 30 * j,
        754,
        x + 38 + 30 * j,
        704,
        x + 51 + 30 * j,
        704,
        x + 14 + 30 * j,
        754,
      )
    c.font = 'italic 800 19px system-ui'
    c.fillStyle = '#e4fcff'
    c.fillText('DIVINGHQ', x + 149, 736)
  }
  rect('#f4faf7', 0, 754, w, 7)
  rect('#7baabd', 0, 761, w, 4)
  const surface = waterline * 1000
  rect(gradient(765, surface, '#70cdda', '#29aebe', '#0476a4'), 0, 765, w, surface - 765)
  // Only a thin strip of surface is visible from the side. Keep both
  // edges level and show the pool below it in cross-section.
  for (let i = 0; i < w * 0.42; i++) {
    const x = rand() * w,
      y = 768 + rand() * 29
    rect(rand() > 0.5 ? '#c0ffff68' : '#018cb390', x, y, 5 + rand() * 44, 0.8 + rand())
  }
  rect(gradient(surface, 1000, '#2aced8', '#089ec7', '#04639d', '#063a6f'), 0, surface, w, 1000 - surface)
  for (let x = -30; x < w; x += 12 + rand() * 65) {
    const length = 30 + rand() * 127
    poly(
      gradient(surface, surface + length, '#d8ffff36', '#9bfcff00'),
      x,
      surface,
      x + rand() * 42,
      surface,
      x + 32,
      surface + length,
      x - 18,
      surface + length,
    )
  }
  rect('#a2f8fd', 0, surface - 2, w, 7)
  rect('#edffff', 0, surface - 2, w, 2.5)
  for (let i = 0; i < w * 0.42; i++) {
    const x = rand() * w,
      y = surface + rand() ** 2 * 36
    rect(rand() < 0.5 ? '#e5ffff75' : '#0073aa65', x, y, 4 + rand() * 39, 0.9 + rand() * 2)
  }
  c.restore()
}
