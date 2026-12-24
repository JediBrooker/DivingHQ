// Side view of the stand. The roller contacts the underside. Its near-side
// footwheel projects above the surface, outside the path of the diver.
export const boardSpan = (support, scale) => Math.min(2.56, 0.48 - support / scale)
export function springboard(c, s, support, scale) {
  c.save()
  c.scale(scale, scale)
  const axle = -boardSpan(support, scale)
  const heel = -4.88
  const rect = (colour, x, y, w, h) => {
    c.fillStyle = colour
    c.fillRect(x, y, w, h)
  }
  function disc(colour, radius) {
    c.fillStyle = colour
    c.beginPath()
    c.arc(0, 0, radius, 0, Math.PI * 2)
    c.fill()
  }
  // Hinged rear anchor and the alignment beam along the concrete plinth.
  rect('#203148', heel, 0.33, axle - heel, 0.075)
  rect('#1c3046', heel - 0.06, 0.105, 0.23, 0.33)
  rect('#526379', heel, 0.165, 0.135, 0.249)
  rect('#142740', heel - 0.14, 0.395, 0.43, 0.05)
  c.save()
  c.translate(axle, 0)
  // Slide rails, feet, bearing block, and the fixed scale on the track.
  rect('#18283b', -0.58, 0.24, 1, 0.128)
  rect('#425973', -0.56, 0.262, 0.96, 0.071)
  rect('#b2ced4', -0.56, 0.232, 0.96, 0.03)
  rect('#0a182b', -0.52, 0.37, 0.25, 0.075)
  rect('#0a182b', 0.16, 0.37, 0.25, 0.075)
  rect('#112037', -0.19, 0.112, 0.38, 0.156)
  rect('#24324d', -0.165, 0.075, 0.33, 0.108)
  for (let i = 0; i <= 20; i++) rect('#deedf6', -0.53 + i * 0.045, 0.27, 0.011, i % 5 === 0 ? 0.046 : 0.022)
  c.restore()

  // The projecting end flexes about the roller, the heel stays anchored.
  c.lineCap = 'butt'
  for (const [colour, y, thickness] of [
    ['#07415a', 0.066, 0.05],
    ['#15989e', 0.034, 0.049],
    ['#63e5d8', 0.01, 0.028],
    ['#c1fff2', 0, 0.009],
  ]) {
    c.beginPath()
    c.moveTo(heel, y)
    c.lineTo(axle, y)
    c.bezierCurveTo((axle * 2) / 3, y, axle / 3, y - 0.47 * s.board, 0, y - s.board)
    c.strokeStyle = colour
    c.lineWidth = thickness
    c.stroke()
  }
  rect('#0b2438', heel - 0.02, 0.014, 0.18, 0.108)
  rect('#a6b7ca', heel + 0.045, 0.046, 0.05, 0.05)

  // Ribbed aqua tread, recessed dark face and stainless hub.
  c.translate(axle, 0.148)
  disc('#101e33', 0.246)
  disc('#28c3cf', 0.231)
  for (let i = 0; i < 36; i++) {
    c.rotate(Math.PI / 18)
    rect(i < 17 ? '#128894' : '#a1faff', -0.009, -0.235, 0.018, 0.042)
  }
  disc('#0c1728', 0.196)
  disc('#37495b', 0.166)
  disc('#192539', 0.142)
  for (let i = 0; i < 6; i++) {
    c.rotate(Math.PI / 3)
    rect('#34465a', -0.016, -0.15, 0.032, 0.113)
  }
  disc('#09192b', 0.077)
  disc('#a9c5d5', 0.045)
  disc('#29374c', 0.022)
  c.restore()
}
