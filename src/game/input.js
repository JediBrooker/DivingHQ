// Remember which key or pointer owns each press so a second finger, key
// repeat, or a release outside the pad cannot trigger an extra action.
export function controls(onDown, onUp, interrupt) {
  const held = new Map()
  function down(id, action) {
    if (held.has(id) || [...held.values()].includes(action) || !onDown(action)) return false
    held.set(id, action)
    return true
  }
  function up(id) {
    const action = held.get(id)
    held.delete(id)
    if (action) onUp(action)
  }
  function cancel(id) {
    if (!held.has(id)) return
    held.clear()
    interrupt()
  }
  return { down, up, cancel, clear: () => held.clear() }
}
