// Individual judging. The numerical sensitivities below are game settings,
// not World Aquatics deductions. Version changes invalidate comparisons
// between panels. No randomness, standings, DD, or timing-meter input.
import { heldAward, livePanel } from '../composables/useScoreTrim.js'
import { review } from './referee.js'

export const panelVersion = 1
// Different sight lines and emphasis on support, form, entry line, and splash.
// The final column is the perceived unsafe head clearance in metres.
export const profiles = [
  [1.12, 0.94, 1.04, 0.93, 0.11],
  [0.96, 1.07, 0.93, 1.14, 0.15],
  [1.04, 1.13, 1.09, 1.02, 0.13],
  [0.88, 1.01, 0.87, 0.89, 0.08],
  [1.08, 0.91, 1.13, 1.06, 0.16],
  [1, 1, 1, 1, 0.12],
  [0.93, 1.09, 0.97, 1.11, 0.1],
].map(([support, form, line, surface, clearance]) => ({ support, form, line, surface, clearance }))

const clamp = (v, min, max) => Math.min(max, Math.max(min, v))
const half = (v) => Math.round(v * 2) / 2
const shapeRules = { A: '10.5.5.1.2', B: '10.5.5.2.2', C: '10.5.5.3.2', D: '10.5.5.4.2' }

export function judge(trace, declaration, profile = profiles[5]) {
  const t = trace
  const p = profile
  const deductions = []
  const launch = t.launchTick ?? 0
  const hit = t.contactTick ?? launch
  const unsafe = t.unsafeReview == null && t.headClearance < p.clearance
  // Prescribed ranges are per fault. A partial position change is a
  // different consideration from a poorly executed declared position.
  function deduct(reason, article, tick, severity, weight) {
    if (severity > 0)
      deductions.push({ reason, article, tick, cost: clamp(half(2 * severity * weight), 0.5, 2) })
  }
  deduct('start', '10.2.2', t.startTick ?? 0, t.startFault, p.support)
  deduct('takeoff', '10.2.3.3', t.liftTick ?? launch, t.standingLift, p.support)
  deduct('balance', '10.2.5.2', t.balanceTick ?? launch, t.balanceFault, p.support)
  deduct('approach', '10.3.2', t.approachTick ?? launch, t.approachFault, p.support)
  deduct('takeoff', '10.4.6', launch, t.launchFault, p.support)
  if (declaration.halfTwists) deduct('twist', '10.4.7', launch, t.supportedTwist, p.form)
  const pos = declaration.position
  if (!t.position || t.position === pos || pos === 'D') {
    if (t.partialShape) deduct('position', '10.1.5', t.shapeTick ?? launch, t.partialShape, p.form)
    else {
      const rule =
        t.unclearShape && declaration.halfTwists && ['B', 'C'].includes(pos)
          ? pos === 'B'
            ? '10.5.5.2.3'
            : '10.5.5.3.3'
          : shapeRules[pos]
      deduct('position', rule, t.shapeTick ?? launch, t.unclearShape || t.shapeFault, p.form)
    }
  }
  if (!(declaration.headFirst ? t.armsBelow : t.armsAbove)) deduct('arms', '10.6.5', hit, t.armFault, p.form)
  if (t.veer)
    deductions.push({
      reason: 'flight',
      article: '10.5.2',
      tick: t.veerTick ?? launch,
      cost: half(t.veer * p.form),
    })
  const contact = t.handContactTick ?? t.footContactTick
  if (contact != null)
    deductions.push({ reason: 'contact', article: '10.5.3', tick: contact, cost: half(1.5 * p.form) })

  // A crooked entry usually also makes a large splash. Treat the angle,
  // line through the surface and displacement as correlated evidence of
  // one entry fault. Extra axial twist is an independent dimension.
  const angle = Math.abs(t.error ?? 0)
  const feet = Math.max((t.footOffset ?? 0) * 3.6, (t.feetFault ?? 0) * 2)
  const bend = (t.entryBend ?? 0) * 3.2
  const line = Math.max(angle / 8.5, feet, bend)
  // The renderer includes a small crown even on a clean platform
  // entry. Only substantial surface disturbance should cost marks.
  const water = Math.max(0, (t.splash ?? 0) - 0.22) * 5.7
  const twist = Math.abs(t.twistError ?? 0) / 12
  const entry = Math.hypot(Math.max(line * p.line, water * p.surface), twist * p.form)
  if (entry >= 0.25) {
    const reason =
      twist * p.form > Math.max(line * p.line, water * p.surface)
        ? 'twist'
        : water * p.surface > line * p.line
          ? 'splash'
          : 'entry'
    let tick = hit
    let detail
    if (reason === 'splash') tick = t.endTick ?? hit
    if (reason === 'entry' && line === feet) {
      tick = t.footTick ?? hit
      if (t.footOffset && !t.feetFault) detail = 'footOffset'
    } else if (reason === 'entry' && line === bend) {
      tick = t.hipTick ?? hit
      detail = 'line'
    }
    deductions.push({
      reason,
      detail,
      article: '10.6.2',
      tick,
      cost: Math.min(9.5, half(entry)),
    })
  }
  const award = Math.max(0, 10 - deductions.reduce((sum, d) => sum + d.cost, 0))
  return { award, unsafe, deductions }
}

// Secretariat, Part Four 9.1.4–9.1.5. Keep original seat order even on
// ties. Award limits precede the single restart deduction in this game.
export function settle(declaration, trace, marks, attempt = 1) {
  const dd = declaration.dd
  if (![5, 7].includes(marks.length) || !Number.isFinite(dd) || dd <= 0)
    throw new RangeError('Invalid individual panel or DD')
  const judges = Array.from(marks, (m) => (typeof m === 'number' ? { award: m } : m))
  for (const j of judges) {
    const v = j?.award
    if (!Number.isFinite(v) || v < 0 || v > 10 || !Number.isInteger(v * 2))
      throw new RangeError('Invalid judge award')
  }
  const decision = review(declaration, trace, attempt)
  const { failed, deduction, findings } = decision
  if (decision.restart || decision.repeat) return { ...decision, points: null, points100: null, slots: [] }
  const unsafe = judges.filter((j) => j.unsafe).length
  if (!failed && unsafe) {
    const majority = unsafe > judges.length / 2
    if (majority) decision.cap = Math.min(2, decision.cap ?? 10)
    findings.push({
      action: majority ? 'cap' : 'individual',
      reason: 'unsafe',
      article: majority ? '10.5.4.2.2' : '10.5.4.2.1',
      tick: trace.headTick ?? trace.launchTick ?? 0,
      discretionary: true,
      cap: 2,
    })
  }
  const rows = judges.map((j, i) => {
    const max = j.unsafe ? 2 : decision.cap
    const value = Math.max(0, heldAward(j.award, failed ? 'failed' : 'cap', max) - deduction)
    return { judge_number: i + 1, value }
  })
  const panel = livePanel(rows, rows.length, 'individual', dd)
  const slots = panel.slots.map((slot, i) => {
    const { award, unsafe = false, deductions = [] } = judges[i]
    return { ...slot, award, unsafe, deductions }
  })
  const kept = slots.reduce((sum, s) => (s.dropped ? sum : sum + s.value), 0)
  const points100 = Math.round(panel.total * 100)
  return { ...decision, unsafe, slots, kept, points100, points: points100 / 100, version: panelVersion }
}

export function scoreDive(declaration, trace, attempt = 1) {
  const marks = profiles.map((p) => judge(trace, declaration, p))
  return settle(declaration, trace, marks, attempt)
}
