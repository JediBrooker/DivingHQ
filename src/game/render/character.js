// Side profile in millimetres from the hip.
const ink = '#1c193d'
const layers = []
function layer(fill, d, stroke, width = 7) {
  layers.push({ fill, path: new Path2D(d), stroke, width })
}

// Neck, shoulder blade and latissimus behind the moving upper arm.
layer(
  '#ffc39a',
  'M-43 -709 L39 -688 Q26 -619 42 -586 Q58 -558 72 -520 L110 -445 L53 -278 L-93 -225 Q-93 -279 -137 -394 Q-168 -496 -85 -555 Q-32 -584 -43 -662Z',
  ink,
  8,
)
layer(
  '#db735e',
  'M-42 -685 L37 -647 L32 -621 Q-10 -617 -27 -598 Q-32 -562 -76 -539 Q-131 -510 -120 -444 L-111 -349 Q-181 -499 -83 -552 Q-26 -578 -42 -685Z',
)
layer('#ffe1bd', 'M37 -595 Q57 -555 72 -511 L82 -483 L51 -531 L20 -557Z')
layer('#f19772', 'M-97 -492 Q-28 -524 19 -463 L25 -387 L-96 -261 Q-87 -341 -108 -366 Q-64 -436 -97 -492Z')
layer('#d86a5a', 'M-119 -432 Q-77 -415 -51 -468 Q-55 -405 -113 -361Z')
layer('#ffe0b3', 'M-120 -442 Q-101 -506 -53 -512 Q-88 -498 -120 -442Z')

// Wrap the back of the suit around the pelvis as the near thigh lifts.
// The opening stays centred on the same joint through the whole pike.
const suitStart = layers.length
const suitShadow = new Path2D(
  'M-102 -279 L4 -371 Q-16 -294 -60 -243 Q-56 -173 -98 -105 C-156 -25 -116 55 -22 61 L54 158 L-195 158 L-195 -218Z',
)
const suitLight = new Path2D('M-146 -23 Q-134 -91 -61 -120 Q-115 -82 -146 -23Z')
function swimsuit(c, flexion) {
  const bend = Math.max(0, Math.min(1, flexion / 1.55))
  const arc = 0.62 + 0.69 * Math.max(-0.38, Math.min(2.76, flexion))
  const radiusY = 125 - 27 * bend
  const radiusX = 121
  const x = -radiusX * Math.cos(arc)
  const y = radiusY * Math.sin(arc)
  const suit = new Path2D(
    'M-96 -257 Q-36 -282 6 -371 Q39 -434 59 -530 Q90 -488 109 -457 Q144 -408 116 -353 Q88 -291 94 -231 Q103 -171 99 -110',
  )
  suit.quadraticCurveTo(97, -69 - 42 * bend, 100 - 14 * bend, -15 - 83 * bend)
  suit.quadraticCurveTo(100 - 21 * bend, 8 - 104 * bend, 88 - 27 * bend, -9 - 87 * bend)
  suit.bezierCurveTo(29 - 58 * bend, -140 + 35 * bend, -84 - 6 * bend, -70 + 0.75 * (y - 83), x + 6, y - 15)
  // The hem follows the thigh, but the glutes stay anchored to the pelvis.
  const hem = arc - 0.1
  suit.quadraticCurveTo(x, y, -radiusX * Math.cos(hem), radiusY * Math.sin(hem))
  if (hem > 0.58) suit.ellipse(0, 0, radiusX, radiusY, 0, Math.PI - hem, Math.PI - 0.58)
  suit.bezierCurveTo(-136, 45 - 16 * bend, -159 + 6 * bend, 22, -158 + 8 * bend, -23)
  suit.bezierCurveTo(-154 + 8 * bend, -109, -80, -135, -96, -257)
  suit.closePath()
  c.save()
  c.lineWidth = 9
  c.strokeStyle = ink
  c.stroke(suit)
  c.fillStyle = '#ed203f'
  c.fill(suit)
  c.clip(suit)
  c.fillStyle = '#a40e38'
  c.fill(suitShadow)
  c.fillStyle = '#fb3848'
  c.fill(suitLight)
  c.strokeStyle = '#ff6e68'
  c.lineWidth = 11
  c.stroke(suit)
  c.restore()
}
layer('#ff4c4d', 'M65 -504 Q124 -432 118 -390 Q115 -363 99 -348 L67 -338 Q104 -396 59 -447Z')
layer('#ff605b', 'M92 -307 Q83 -249 94 -176 L91 -145 Q63 -219 76 -252Z')
layer('#bf163e', 'M-86 -264 Q-44 -281 -6 -342 Q-37 -279 -87 -248Z')

// Narrow shoulder strap and cross-back band, separate from the arm.
layer(
  '#f52542',
  'M-136 -471 Q-80 -562 -17 -571 Q27 -578 72 -508 L60 -471 Q26 -549 -10 -548 Q-67 -543 -132 -435Z',
  ink,
  6,
)
layer('#ff7560', 'M-125 -479 Q-67 -562 -18 -568 Q24 -577 61 -519 Q23 -559 -12 -560 Q-55 -556 -125 -479Z')
layer('#cc143e', 'M-133 -444 Q-81 -397 22 -404 L11 -377 Q-52 -366 -127 -408Z', ink, 6)

// Keep the hair, knot, and face together when the chin tucks.
const headStart = layers.length
layer('#272257', 'M-106 -774 C-167 -750 -229 -811 -198 -870 C-164 -931 -64 -908 -65 -838Z', ink, 9)
layer('#534caa', 'M-197 -848 Q-176 -919 -105 -881 Q-148 -889 -170 -846 L-173 -862Z')
layer('#9193f3', 'M-189 -864 Q-165 -898 -134 -886 L-162 -870 L-159 -878Z')
layer('#e51e45', 'M-178 -789 Q-160 -842 -80 -851 L-75 -828 Q-132 -822 -157 -773Z', '#641939', 6)
// Three-quarter profile, with a strong upper eyelid and an aqua iris.
layer(
  '#ffdbb7',
  'M-90 -699 Q-87 -836 69 -800 Q148 -761 126 -680 L143 -649 L166 -633 L143 -621 L138 -584 L108 -547 Q36 -548 -15 -595 L-85 -619Z',
  ink,
  8,
)
layer('#f29580', 'M-72 -688 L-18 -715 L6 -606 Q49 -555 106 -552 L60 -558 L-16 -594 L-73 -608Z')
layer('#fff6e8', 'M36 -674 Q78 -707 115 -670 L103 -622 Q55 -610 39 -642Z')
layer('#12304b', 'M72 -678 Q110 -691 108 -653 Q105 -615 82 -620 Q58 -632 72 -678')
layer('#00babe', 'M70 -644 Q85 -635 107 -655 Q101 -614 81 -622Z')
layer('#ffffff', 'M76 -667 a9 9 0 1 0 18 0 a9 9 0 1 0 -18 0 M91 -634 a4 4 0 1 0 8 0 a4 4 0 1 0 -8 0')
layer('#241637', 'M19 -694 Q56 -683 79 -695 Q102 -701 119 -670 Q88 -680 49 -661 L57 -647 L20 -678 L38 -674Z')
layer('#321e40', 'M46 -724 L116 -705 L104 -715 L47 -735Z')
layer('#ee8d80', 'M34 -619 L76 -605 L34 -601 L14 -608Z')
layer('#8d4256', 'M107 -593 L140 -596 L135 -588Z')
layer('#ffffff', 'M124 -650 L148 -635 L129 -637Z')

// Swept, indigo fringe, a cool rim light, and individual locks.
layer(
  '#201e50',
  'M-112 -569 L-108 -615 L-144 -595 Q-116 -648 -146 -712 Q-162 -805 -64 -838 Q9 -866 96 -819 Q140 -806 168 -759 L139 -771 Q165 -737 126 -682 Q100 -736 67 -739 L91 -724 Q49 -726 23 -752 Q50 -689 13 -653 L-1 -689 Q-22 -643 -10 -603 Q-45 -616 -55 -637 L-64 -585 L-81 -606Z',
  ink,
  10,
)
layer(
  '#4c47a0',
  'M-140 -719 Q-139 -791 -70 -816 Q8 -853 105 -802 L76 -803 Q127 -784 141 -751 Q74 -799 30 -786 L44 -772 L-21 -783 L-89 -762 L-121 -702 L-121 -742Z',
)
layer(
  '#8b8fea',
  'M-131 -739 Q-118 -795 -52 -806 L-69 -788 L-35 -797 L-55 -764 L-70 -777 L-94 -755 L-89 -776Z M45 -804 L77 -780 L60 -781 L95 -752 L28 -785Z',
)
layer('#aaaefe', 'M-113 -766 L-89 -790 L-80 -786 L-100 -770Z M-51 -793 L-26 -803 L-40 -787Z')
layer('#ffb58a', 'M-45 -668 Q-74 -691 -79 -661 Q-66 -607 -36 -621 L-27 -633Z', ink, 5)
layer('#b3575e', 'M-65 -660 Q-47 -661 -50 -636 L-58 -649Z')
layer('#191638', 'M-40 -735 Q-11 -644 -29 -575 L-58 -682Z')
layer('#ffcf4a', 'M-123 -739 L-84 -724 L-87 -714 L-128 -728Z M-127 -716 L-95 -705 L-99 -695 L-131 -707Z')

export function body(c, lean, thigh, neck = 0) {
  c.save()
  c.rotate(lean)
  c.scale(0.001, 0.001)
  c.lineJoin = 'round'
  for (const layer of layers) {
    if (layer === layers[suitStart]) swimsuit(c, lean + thigh)
    if (layer === layers[headStart]) {
      // Pivot above the shoulders, leaving room between jaw and arm.
      c.translate(0, -590)
      c.rotate(neck)
      c.translate(13, -160)
      c.scale(0.816, 0.84)
      c.translate(0, 696)
    }
    const { fill, path, stroke, width } = layer
    if (stroke) {
      c.strokeStyle = stroke
      c.lineWidth = width
      c.stroke(path)
    }
    c.fillStyle = fill
    c.fill(path)
  }
  c.restore()
}

// The wider shoulder line comes into view as the diver twists. The chest
// and the open racerback are separate silhouettes, as are face and bun.
const facingLayers = [
  [
    '#ffbc94',
    'M-54 -678 L-54 -605 Q-63 -580 -155 -556 L-167 -502 Q-128 -430 -115 -351 L-115 -215 L114 -215 L117 -350 Q127 -439 167 -502 L154 -556 Q63 -580 54 -605 L54 -678Z',
  ],
  ['#dc705e', 'M-54 -639 L-54 -605 L-130 -560 Q-4 -574 42 -603 L54 -639Z'],
  [
    '#ed203f',
    'M-120 -560 L-96 -569 Q0 -430 96 -569 L120 -560 Q94 -505 146 -432 Q97 -283 119 -203 L151 -58 Q76 -25 47 45 L-47 45 Q-76 -25 -151 -58 L-119 -203 Q-97 -283 -146 -432 Q-94 -505 -120 -560Z',
  ],
  ['#a40e38', 'M-146 -432 Q-103 -307 -150 -58 L-114 -45 Q-55 -282 -146 -432Z'],
  ['#ff605b', 'M89 -361 Q89 -191 121 -106 L94 -96 Q68 -219 89 -361Z'],
  ['#ffc39a', 'M-114 -698 C-124 -871 124 -871 114 -698 Q102 -607 0 -595 Q-102 -607 -114 -698Z'],
  [
    '#201e50',
    'M-120 -678 Q-129 -734 -147 -718 L-124 -761 L-145 -756 Q-116 -863 -15 -849 Q128 -873 133 -719 L115 -739 L103 -676 L89 -731 L48 -757 L64 -725 L-13 -748 L-68 -734 L-44 -772 L-91 -726 L-99 -665Z',
  ],
  ['#7169ce', 'M-113 -774 Q-65 -841 28 -819 L2 -803 L18 -801 Q-49 -802 -113 -774Z'],
  [
    '#201e50',
    'M-86 -704 L-28 -703 Q-48 -638 -76 -695Z M86 -704 L28 -703 Q48 -638 76 -695Z M-19 -632 Q0 -638 19 -632 Q3 -627 -19 -632',
  ],
  ['#fff7df', 'M-60 -699 h9 v9 h-9Z M53 -699 h9 v9 h-9Z'],
]
const backLayers = [
  [
    '#ffb98d',
    'M-117 -533 L-26 -434 L-119 -336 Q-92 -184 0 -174 Q92 -184 119 -336 L26 -434 L117 -533 Q0 -563 -117 -533Z',
  ],
  [
    '#e94452',
    'M-116 -565 L0 -451 L116 -565 L121 -538 L18 -433 L125 -340 L116 -315 L0 -415 L-116 -315 L-125 -340 L-18 -433 L-121 -538Z',
  ],
  ['#201e50', 'M-125 -685 Q-116 -595 0 -598 Q130 -613 126 -729 Q35 -877 -125 -685Z'],
  ['#4c47a0', 'M-93 -717 Q-34 -648 37 -700 Q-21 -619 -93 -717Z'],
]
const bun = [
  ['#201e50', 'M-62 -810 C-126 -950 128 -950 62 -810Z'],
  ['#f33e52', 'M-74 -842 Q0 -879 74 -842 L62 -825 L-66 -825Z'],
]
const paths = (layers) => layers.map(([fill, d]) => [fill, new Path2D(d)])
const front = paths([...bun, ...facingLayers])
const back = paths([...bun, ...facingLayers.slice(0, 8), ...backLayers])
export function across(c, chest) {
  c.save()
  c.scale(0.001, 0.001)
  c.lineWidth = 7
  c.lineJoin = 'round'
  c.strokeStyle = ink
  for (const [colour, path] of chest ? front : back) {
    if (['#201e50', '#ffc39a', '#ed203f', '#ffbc94'].includes(colour)) c.stroke(path)
    c.fillStyle = colour
    c.fill(path)
  }
  c.restore()
}
