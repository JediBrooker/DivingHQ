// World Aquatics, Part Four (February 2026). The motion observer supplies
// the facts. Keep judgement thresholds and the points arithmetic elsewhere.
export function review(declaration, trace, attempt = 1) {
  const t = trace
  const findings = []
  const launch = t.launchTick ?? 0
  const hit = t.contactTick ?? launch
  const armstand = declaration.group === 6
  function add(action, reason, article, tick, discretionary = false, cap = null) {
    findings.push({ action, reason, article, tick, discretionary, cap })
  }
  function outcome() {
    const caps = findings.filter((f) => f.action === 'cap').map((f) => f.cap)
    const has = (action) => findings.some((f) => f.action === action)
    return {
      findings,
      failed: has('fail'),
      repeat: has('repeat'),
      restart: has('restart') && !has('fail'),
      cap: caps.length ? Math.min(...caps) : null,
      deduction: has('deduct') ? 2 : 0,
    }
  }
  function stop(reason, article, tick, discretionary = false) {
    if (attempt === 2) add('fail', 'secondStart', '8.6.5.1', tick)
    else add('restart', reason, article, tick, discretionary)
    return outcome()
  }

  if (t.refused) add('fail', 'refusal', '8.5.7', 0)
  if (t.secondsAfterWarning >= 60) add('fail', 'delay', '8.5.5', t.deadlineTick ?? 0)
  if (t.earlyStart && t.repeatGranted) add('repeat', 'start', '8.5.6', 0, true)
  if (findings.length) return outcome()

  if (armstand && !t.allowRecovery) {
    if (t.movedHandTick != null) return stop('handMoved', '8.6.2.1', t.movedHandTick, true)
    if (t.feetDownTick != null) return stop('feetDown', '8.6.2.2', t.feetDownTick, true)
    if (t.bodyContactTick != null) return stop('contact', '8.6.2.3', t.bodyContactTick, true)
  } else if (!armstand && t.stopTick != null) {
    if (t.running && t.steps > 0) return stop('approach', '8.6.1.1', t.stopTick)
    if (!t.running && t.pressStarted) return stop('takeoff', '8.6.1.2', t.stopTick)
  }

  if (t.assistanceConfirmed) add('fail', 'assistance', '8.7', t.assistanceTick ?? launch, true)
  if (declaration.height === 3) {
    let both = false
    for (const jump of t.jumps ?? []) {
      if (!jump.airborne) continue
      if (both && jump.feet === 2) {
        add('fail', 'doubleBounce', '8.6.5.2', jump.tick)
        break
      }
      both = jump.feet === 2
    }
  }
  if (t.running && t.hurdleFeet === 2) add('fail', 'hurdle', '8.6.5.3', t.hurdleTick ?? launch)
  if (!armstand && t.simultaneous === false) add('fail', 'takeoff', '8.6.5.4', launch)
  if (Math.abs(t.twistError) >= 90) add('fail', 'twist', '8.6.5.5', hit)

  const wet = t.wetAt ?? {}
  const first = (...keys) => Math.min(...keys.map((k) => wet[k] ?? Infinity))
  const handsOrHead = first('head', 'wrist', 'palm', 'fingers')
  const feet = first('ankle', 'toes')
  if (declaration.headFirst && feet < handsOrHead) add('fail', 'feetFirst', '8.6.5.6', feet)
  if (!declaration.headFirst && handsOrHead < feet) add('fail', 'headFirst', '8.6.5.7', handsOrHead)
  if (
    t.differentNumber ||
    (t.performedNumber != null && String(t.performedNumber) !== String(declaration.number))
  )
    add('fail', 'number', '8.4.6', hit, true)

  if (findings.some((f) => f.action === 'fail')) return outcome()
  if (t.position && declaration.position !== 'D' && t.position !== declaration.position)
    add('cap', 'position', '8.4.7', t.shapeTick ?? launch, true, 2)
  if (declaration.headFirst && t.armsBelow > 0) add('cap', 'arms', '8.6.7.2', hit, false, 4.5)
  if (!declaration.headFirst && t.armsAbove > 0) add('cap', 'arms', '8.6.7.1', hit, false, 4.5)
  if (declaration.flying && t.straightDegrees < (declaration.halfSomersaults <= 2 ? 90 : 180))
    add('cap', 'flight', '8.6.7.3', t.shapeTick ?? launch, false, 4.5)
  if (t.unsafeReview) add('cap', 'unsafe', '10.5.4.1.2', t.headTick ?? launch, true, 2)
  if (attempt === 2) add('deduct', 'restart', '8.6.3', 0)
  return outcome()
}
