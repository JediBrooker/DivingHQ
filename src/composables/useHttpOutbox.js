// Action-outbox composable.
//
// Unified bridge between src/lib/outbox.js (protocol-agnostic) and
// both HTTP write endpoints and socket-based Control Room operations.
// Durable meet-time writes share an IDB-backed outbox. Live progression
// and event status changes require current control and a direct answer;
// replaying either later could undo another operator's work.
//
// Two transport modes, dispatched by action_type prefix:
//   • 'socket:<event>'  → socket.emit with ack callback
//   • anything else     → fetch (HTTP)
//
// Both share the same outbox singleton, drain lock, and
// socket-connect → drain trigger.

import { useAuthStore } from '@/stores/auth'
import { useSocket } from './useSocket'
import { getOutbox } from './useOutbox'
import { showWarning } from './useNotify'
import i18n from '@/i18n'

let activeDrain = null
let obsoleteProgressionNotified = false

// Releases before exclusive event control persisted these operations. The
// app-wide drain can run on any screen before Control Room mounts, so the
// fence belongs at the shared send boundary, not in a view's cleanup.
// A final refusal keeps evidence in the outbox without offering a retry
// that could later revive an obsolete cursor or finalisation.
function refuseQueuedProgression(entry, notify = false) {
  const action = entry.action_type
  let statusWrite = action === 'event_status_flip'
  if (!statusWrite && !action?.startsWith('socket:')) {
    const { method, url } = entry.payload || {}
    if (typeof url === 'string' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method).toUpperCase())) {
      try {
        statusWrite = /^\/api\/events\/[^/]+\/status\/?$/.test(new URL(url, 'https://outbox.invalid').pathname)
      } catch { /* malformed URLs follow the normal sender's refusal */ }
    }
  }
  if (action !== 'socket:set_active_diver' && action !== 'set_active_diver' && !statusWrite) return
  const message = i18n.global.t('control.queued_action_stopped')
  if (notify && !obsoleteProgressionNotified) {
    obsoleteProgressionNotified = true
    showWarning(message)
  }
  const error = new Error(message)
  error.final = true
  throw error
}

// --- HTTP send ---------------------------------------------------

async function httpSend(entry) {
  const { method, url, body } = entry.payload
  const headers = {
    'Content-Type': 'application/json',
    'X-Idempotency-Key': entry.idempotency_key,
  }

  let res
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: body == null ? undefined : JSON.stringify({
        ...body,
        actor_local_time: entry.actor_local_time,
      }),
    })
  } catch (err) {
    // fetch() only rejects when the request never got an answer, so
    // this didn't cost an attempt (see drain()).
    const offline = new Error(`network: ${err.message}`)
    offline.offline = true
    throw offline
  }

  let data = null
  try { data = await res.json() } catch { /* non-JSON response */ }

  if (res.ok) return { ok: true, response: data }

  if (res.status === 409) {
    const err = new Error((data && data.error) || 'conflict')
    err.kind = 'conflict'
    err.conflict = data || { status: 409 }
    throw err
  }

  const errBody = data && data.error ? data.error : `HTTP ${res.status}`
  const err = new Error(errBody)
  err.status = res.status
  throw err
}

// --- Socket send -------------------------------------------------

// JudgeView predates the 'socket:' prefix and pushes plain 'submit_score'
// entries, and they drain through here like everything else (it had its
// own copy of socketSend once). Routing one to httpSend would fire
// fetch(undefined) and burn the entry's retries until it was marked
// failed, so the legacy name counts as a socket action.
const LEGACY_SOCKET_ACTIONS = new Set(['submit_score'])

function isSocketAction(actionType) {
  return actionType.startsWith('socket:') || LEGACY_SOCKET_ACTIONS.has(actionType)
}

// Refusals that sending again can't change, per socket event, so the
// outbox closes the entry on the first one (err.final) instead of
// retrying it into 'failed'. event_not_live on a score: the event has
// finished (or gone back to Upcoming) and the server won't take marks for
// it however many times it's asked. The judge screen tells the judge.
//
// Only here for submit_score on purpose. The referee calls answer
// event_not_live too, but nothing on the Control Room explains a closed
// entry yet, and there a parked 'failed' with its Retry is the clearer
// thing to show.
const FINAL_REFUSALS = {
  submit_score: new Set(['event_not_live']),
}

function isFinalRefusal(eventName, reason) {
  return !!FINAL_REFUSALS[eventName]?.has(reason)
}

function socketSend(s, entry) {
  if (!s || !s.connected) {
    const offline = new Error('socket disconnected')
    offline.offline = true
    throw offline
  }
  const eventName = entry.action_type.startsWith('socket:')
    ? entry.action_type.slice('socket:'.length)
    : entry.action_type
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      // No ack in 10s. It may still have landed, so the drain holds the
      // queue behind it rather than letting later actions go first.
      const err = new Error('timeout')
      err.ambiguous = true
      reject(err)
    }, 10000)
    s.emit(eventName, {
      ...entry.payload,
      idempotency_key: entry.idempotency_key,
      actor_local_time: entry.actor_local_time,
    }, (response) => {
      clearTimeout(timer)
      if (response?.ok) {
        resolve({ ok: true, response })
      } else if (response?.conflict) {
        const err = new Error(response.error || 'conflict')
        err.kind = 'conflict'
        err.conflict = response.conflict
        reject(err)
      } else {
        const err = new Error(response?.error || 'rejected')
        if (isFinalRefusal(eventName, response?.error)) err.final = true
        reject(err)
      }
    })
  })
}

// --- Unified send ------------------------------------------------

function unifiedSend(drain, entry) {
  // IndexedDB and the previous send can both yield. Recheck before each
  // transport call so a stopped drain can leave this action queued.
  if (!isCurrentDrain(drain)) {
    throw Object.assign(new Error('Outbox session ended'), { offline: true })
  }
  refuseQueuedProgression(entry, true)
  if (isSocketAction(entry.action_type)) {
    return socketSend(drain.socket, entry)
  }
  return httpSend(entry)
}

// --- Drain scheduling --------------------------------------------

function isCurrentDrain(drain) {
  return drain && activeDrain === drain && drain.auth.user?.id === drain.userId
}

function scheduleDrain(drain = activeDrain) {
  if (!isCurrentDrain(drain)) return
  if (drain.running) {
    drain.requested = true
    return
  }
  const outbox = getOutbox()
  drain.running = true
  Promise.resolve().then(async () => {
    drain.requested = false
    clearTimeout(drain.retryTimer)
    drain.retryTimer = null
    try {
      if (!isCurrentDrain(drain)) return
      const result = await outbox.drain({ send: (entry) => unifiedSend(drain, entry) })
      // The outbox says when a retry is due (backoff after a failure, or
      // an entry another tab left inflight going stale). Without this a
      // retry only happened on the next reconnect or the next tap.
      if (isCurrentDrain(drain) && result?.retryInMs != null) {
        clearTimeout(drain.retryTimer)
        drain.retryTimer = setTimeout(() => {
          drain.retryTimer = null
          scheduleDrain(drain)
        }, result.retryInMs)
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[outbox] drain failed:', err.message)
    } finally {
      drain.running = false
      // A new entry can arrive after drain() has already read the queue.
      if (drain.requested) scheduleDrain(drain)
    }
  })
}

// Send whatever's queued now, for a screen that pushes onto the outbox
// itself instead of through queueAction (the judge keypad). Same sender,
// same lock and the same retry timer as every other drain.
export function drainOutboxNow() {
  scheduleDrain()
}

// Manual retry for entries that ran out of attempts (the offline
// banner's Retry button). Requeues them and drains straight away.
export async function retryFailedActions() {
  const drain = activeDrain
  if (!isCurrentDrain(drain)) return 0
  const outbox = getOutbox()
  // Nothing past the retention window gets resent: the server has
  // forgotten its idempotency key by then, so a replay could land twice.
  await outbox.gc().catch(() => {})
  const n = await outbox.retryFailed()
  if (n) scheduleDrain(drain)
  return n
}

// Attach the connect -> drain hook to the socket, once, and kick a drain
// straight away if we're already online.
//
// The immediate drain is the important half. The socket connects during
// app boot, long before any of this runs, so waiting for the *next*
// 'connect' stranded whatever a previous session left in the queue: the
// entry sat pending until the operator happened to reconnect or make
// another write.
//
// Exported so App.vue can arm it for the whole session (see
// useOutboxSync). Until then the hook only existed while the Control
// Room was on screen, and a judge or operator who refreshed mid-meet
// could sit reconnected on some other route with unsent scores in IDB.
export function armOutboxDrain(auth, socket) {
  const userId = auth.user?.id
  if (!userId || (activeDrain?.socket === socket && activeDrain.userId === userId)) return
  disarmOutboxDrain()
  const drain = { auth, userId, socket, running: false, requested: false, retryTimer: null, onConnect: () => scheduleDrain(drain) }
  activeDrain = drain
  socket.on('connect', drain.onConnect)
  if (socket.connected) scheduleDrain(drain)
}

// Wait for one queued entry to settle. Resolves 'synced' once the server
// took it, 'failed' once the outbox gave up on it (or parked it as a
// conflict, or the server refused it for good), and 'pending' if it's still queued when the time runs out,
// which is the offline case, or a server that keeps saying no while the
// retries tick over. Never rejects.
//
// For the few actions whose success toast only means something once the
// server has said yes. An announce the server refused used to toast
// "Announced" all the same.
export function waitForOutboxEntry(key, { timeoutMs = 8000 } = {}) {
  const ob = getOutbox()
  if (!ob || !key) return Promise.resolve('pending')
  return new Promise((resolve) => {
    let done = false
    let off = () => {}
    const finish = (status) => {
      if (done) return
      done = true
      clearTimeout(timer)
      off()
      resolve(status)
    }
    async function check() {
      try {
        const e = await ob.getEntry(key)
        if (!e) return
        if (e.status === 'synced') finish('synced')
        else if (['failed', 'conflict', 'cancelled', 'rejected'].includes(e.status)) finish('failed')
      } catch { /* look again on the next change */ }
    }
    const timer = setTimeout(() => finish('pending'), timeoutMs)
    off = ob.on('change', check)
    check()
  })
}

// Entries stay in IndexedDB under their fingerprint when a session ends.
export function disarmOutboxDrain() {
  const drain = activeDrain
  activeDrain = null
  obsoleteProgressionNotified = false
  if (!drain) return
  drain.socket.off('connect', drain.onConnect)
  clearTimeout(drain.retryTimer)
}

// --- Public composable -------------------------------------------

export function useHttpOutbox() {
  const auth = useAuthStore()
  const socket = useSocket()
  armOutboxDrain(auth, socket)

  async function queueAction({ method, url, body, actionType }) {
    refuseQueuedProgression({ action_type: actionType, payload: { method, url, body } })
    const drain = activeDrain
    const ob = getOutbox()
    const key = await ob.push(actionType, { method, url, body })
    scheduleDrain(drain)
    return key
  }

  async function queueSocketAction(eventName, payload) {
    refuseQueuedProgression({ action_type: `socket:${eventName}`, payload })
    const drain = activeDrain
    const ob = getOutbox()
    const key = await ob.push(`socket:${eventName}`, payload)
    scheduleDrain(drain)
    return key
  }

  return { queueAction, queueSocketAction, outbox: getOutbox() }
}
