// Each control belongs to one physical key or pointer. A second press can
// prepare the next control, but only while its owner keeps holding it.
export function controls(onDown, onUp, interrupt, onPrepare = () => {}) {
  const held = new Map()
  let pending
  function prepare(next) {
    pending = next
    onPrepare(next?.action ?? '')
  }
  function down(id, action, after) {
    if (held.has(id) || pending?.id === id || pending?.action === action) return false
    if ([...held.values()].includes(action)) return false
    if (after) {
      if (pending || ![...held.values()].includes(after)) return false
      prepare({ id, action, after })
    } else {
      if (!onDown(action)) return false
      held.set(id, action)
    }
    return true
  }
  function up(id) {
    if (pending?.id === id) return prepare()
    const action = held.get(id)
    if (!action) return
    held.delete(id)
    onUp(action)
    if (pending?.after === action) {
      const next = pending
      prepare()
      down(next.id, next.action)
    }
  }
  function clear() {
    held.clear()
    prepare()
  }
  function cancel(id) {
    if (pending?.id === id) return prepare()
    if (!held.has(id)) return
    clear()
    interrupt()
  }
  return { down, up, cancel, clear, action: (id) => held.get(id) }
}
