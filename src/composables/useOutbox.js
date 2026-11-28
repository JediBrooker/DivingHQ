// Vue composable wrapping src/lib/outbox.js with reactive refs.
//
// Pure-JS outbox doesn't know about Vue, so this file translates its
// EventEmitter-style change events into Vue refs so components can
// `const { pendingCount, isOffline } = useOutbox()` and let the
// template re-render on every state change.
//
// Singleton model: the first call to useOutbox() creates the outbox
// and wires the socket listener, every subsequent call just returns
// the same refs. Multiple components watching pendingCount don't fan
// out to multiple IDB scans, one 'change' event triggers one refresh
// and every consumer sees the same value.
//
import { ref, computed, watch, effectScope, onScopeDispose } from 'vue'
import { createOutbox, createIdbBackend, STATUSES } from '@/lib/outbox'
import { fingerprintFromUser } from '@/lib/userFingerprint'
import { useSocket } from './useSocket'
import { useAuthStore } from '@/stores/auth'

// ---- Singleton state ------------------------------------------
// Created on the first getOutbox() call. Kept module-scope so
// multiple component mounts share one instance.

let instance = null
let instanceFingerprint = null   // whose queue the singleton is scoped to
let refreshTimer = null
let offlineScope = null   // detached effectScope owning the socket watch
let offlineUserId = null  // whose socket that watch is on

// How long a socket that has never connected gets before the banner
// calls it offline (see the watch in useOutbox). A normal connect on
// venue wifi lands well inside this.
const FIRST_CONNECT_GRACE_MS = 4000

const counts = ref({ pending: 0, inflight: 0, synced: 0, conflict: 0, failed: 0 })
const offlineSince = ref(null)        // Date | null, set on disconnect, cleared on reconnect
const lastSyncedAt = ref(null)        // Date | null, most recent successful drain

async function refresh() {
  const current = instance
  if (!current) return
  const all = await current.list({})
  if (current !== instance) return
  const next = { pending: 0, inflight: 0, synced: 0, conflict: 0, failed: 0 }
  let latest = null
  for (const e of all) {
    next[e.status] = (next[e.status] || 0) + 1
    if (e.status === STATUSES.SYNCED && e.synced_at) {
      const t = Date.parse(e.synced_at)
      if (!latest || t > latest) latest = t
    }
  }
  counts.value = next
  lastSyncedAt.value = latest ? new Date(latest) : null
}

export function getOutbox() {
  const auth = useAuthStore()
  const fingerprint = fingerprintFromUser(auth.user)

  // The fingerprint is baked into the instance: push() stamps it onto every
  // entry and drain() refuses to touch anyone else's. Sign out and back in
  // as somebody else on the same laptop (which is what a shared meet-desk
  // machine is) and the singleton would still be scoped to the person who
  // left, so the new operator's queue would never drain. Rebuild instead.
  if (instance && instanceFingerprint !== fingerprint) {
    if (refreshTimer) {
      clearInterval(refreshTimer)
      refreshTimer = null
    }
    instance = null
    counts.value = { pending: 0, inflight: 0, synced: 0, conflict: 0, failed: 0 }
    lastSyncedAt.value = null
  }

  if (!instance) {
    instanceFingerprint = fingerprint
    instance = createOutbox({
      backend: createIdbBackend(),
      userFingerprint: fingerprint,
    })

    // Refresh counts on every outbox state change. push/drain/
    // resolveConflict all emit 'change'.
    instance.on('change', refresh)

    // Initial scan, the outbox might have leftover entries from a
    // prior session that didn't drain before the tab closed. Clear out
    // finished entries past the 72h retention first. outbox.js always
    // said that happens at startup but nothing called gc(), so every
    // synced score sat in IndexedDB for good, and a failed or conflicted
    // one from last week kept the offline banner up on every visit.
    instance.gc().catch(() => {}).finally(refresh)

    // Periodic refresh as a safety net in case a 'change' event
    // is dropped (e.g., the page was hidden and Visibility-paused).
    // 30s is cheap and bounded, list() is O(n) over a small queue anyway.
    refreshTimer = setInterval(refresh, 30000)
    if (typeof refreshTimer.unref === 'function') refreshTimer.unref()
  }
  return instance
}

// ---- Public composable ----------------------------------------

export function useOutbox() {
  const outbox = getOutbox()
  const uid = useAuthStore().user?.id || null

  // The socket is per identity, and after a sign-out its lease is dropped
  // and it disconnects for good. A watch left on it would read "offline"
  // forever for whoever signs in next, so rebuild it for the new user.
  if (offlineScope && offlineUserId !== uid) {
    offlineScope.stop()
    offlineScope = null
    offlineSince.value = null
  }
  if (!offlineScope) {
    offlineUserId = uid
    const socket = useSocket()
    // Track offline duration via the existing socket singleton.
    // We watch isConnected rather than subscribing to connect/
    // disconnect events directly so we don't race with the
    // composable's own listeners. The watcher lives in a DETACHED
    // effect scope: it's created during the first consumer's setup,
    // and a component-scoped watcher would die when that component
    // unmounts while the singleton state lives on, silently killing
    // offline tracking for every later consumer. Learned that one
    // the hard way.
    //
    // A socket that hasn't connected YET isn't an outage. On a fresh
    // page load it's still dialling in, and reading that as offline
    // put "Offline for 0s" up on every load of the judge, diver and
    // coach screens once the banner showed again. So the first look
    // gets a grace period; a real drop (connected, then not) counts
    // straight away, and a page opened with no network still says so,
    // dated from when it opened.
    offlineScope = effectScope(true)
    offlineScope.run(() => {
      let graceTimer = null
      onScopeDispose(() => clearTimeout(graceTimer))
      watch(socket.isConnected, (connected, was) => {
        clearTimeout(graceTimer)
        graceTimer = null
        if (connected) {
          offlineSince.value = null
        } else if (was === true) {
          offlineSince.value = new Date()
        } else if (offlineSince.value === null) {
          const since = new Date()
          graceTimer = setTimeout(() => {
            graceTimer = null
            if (!socket.isConnected.value) offlineSince.value = since
          }, FIRST_CONNECT_GRACE_MS)
        }
      }, { immediate: true })
    })
  }

  return {
    outbox,
    counts,
    offlineSince,
    lastSyncedAt,
    isOffline: computed(() => offlineSince.value !== null),
    pendingCount: computed(() => counts.value.pending),
    // Everything the server hasn't confirmed yet: queued plus mid-send.
    // An inflight entry is just as unsent as a queued one if the tab
    // goes away now, so leave-page guards should count both.
    unsyncedCount: computed(() => counts.value.pending + counts.value.inflight),
    failedCount: computed(() => counts.value.failed),
    conflictCount: computed(() => counts.value.conflict),
    // "hasActivity": a single boolean components use to decide
    // whether to render the offline banner / sync chips at all.
    // True when offline OR when there are pending / inflight /
    // failed / conflict entries even though we're online (the drain
    // might still be in flight, or hit a transient retry).
    hasActivity: computed(() =>
      offlineSince.value !== null
      || counts.value.pending > 0
      || counts.value.inflight > 0
      || counts.value.failed > 0
      || counts.value.conflict > 0
    ),
    refresh,
  }
}

// Test-only escape hatch. Not exported from the module's default
// surface, consumers should import it explicitly. Lets tests reset
// the singleton between cases.
export function _resetOutboxForTests() {
  if (refreshTimer) {
    clearInterval(refreshTimer)
    refreshTimer = null
  }
  if (offlineScope) {
    offlineScope.stop()
    offlineScope = null
  }
  offlineUserId = null
  instance = null
  instanceFingerprint = null
  counts.value = { pending: 0, inflight: 0, synced: 0, conflict: 0, failed: 0 }
  offlineSince.value = null
  lastSyncedAt.value = null
}
