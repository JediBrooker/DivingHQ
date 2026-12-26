import { uiText } from '../lib/copy.js'
import { clearPendingNativeNavigation } from '@/lib/native-platform'
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { idbClear, cachedFetch, discardResponseBody } from '@/lib/idbCache'
import { fingerprintFromUser } from '@/lib/userFingerprint'
import i18n, { setLocale, currentLocale } from '@/i18n'
import { roleLabels } from '@/lib/roleLabels'

export const useAuthStore = defineStore('auth', () => {
  // The session credential (the JWT) lives in an httpOnly cookie now,
  // the browser sends it automatically and JS can't read it, which
  // closes the XSS token-theft vector the old sessionStorage token left open.
  //
  // What we keep here is only the decoded IDENTITY (id, org_roles,
  // locale...), delivered in the login/refresh response bodies and
  // rehydrated from /api/auth/me on boot. The server re-verifies the
  // cookie on every request, so `user` is display/routing state, never
  // a credential. Tampering with it changes UI hints only, never access.
  const user = ref(null)
  // Native resume/session checks may overlap logout and a new login. A late
  // response from the old account must not replace the newly saved identity.
  let sessionGeneration = 0

  // Same identity, mirrored so a reload with no network can still tell who
  // is signed in. It is NOT a credential: the cookie is, and the server
  // re-checks it on every request. The worst a stale copy buys you is one
  // screen of chrome before the first API call 401s, and apiFetch() below
  // turns that into a redirect to /login.
  //
  // Without this, refreshing mid-meet on flaky venue wifi bounced the
  // operator to a login page they couldn't use, because fetchMe() read
  // "the network is down" as "you are anonymous".
  //
  // sessionStorage, deliberately, NOT localStorage. dhq_session is persistent
  // now, but it still ends (sign out, revocation, 90 idle days) in ways this
  // mirror can't see from an offline tab. A mirror that outlives it would
  // resurrect the previous user on the next offline boot, and since the idb
  // cache is keyed by this identity's fingerprint, the next person at a
  // shared meet-desk laptop would be shown as them and served their cached
  // reads. Tying the mirror to the tab keeps its lifetime at or below the
  // credential's. A tab opened fresh while offline gets no identity, which
  // is the safe answer.
  const IDENTITY_KEY = 'dhq_identity'

  function cacheIdentity(u) {
    try {
      if (u && u.id) {
        const mirror = { ...u }
        delete mirror.date_of_birth
        delete mirror.gender
        sessionStorage.setItem(IDENTITY_KEY, JSON.stringify(mirror))
      }
      else sessionStorage.removeItem(IDENTITY_KEY)
    } catch { /* private mode, quota; the app works without it */ }
  }

  function readCachedIdentity() {
    try {
      const raw = sessionStorage.getItem(IDENTITY_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      return parsed && parsed.id ? parsed : null
    } catch {
      return null
    }
  }

  const isLoggedIn = computed(() => !!user.value)

  // Stable per-identity key for scoping client-side caches (idbCache,
  // outbox) so a shared device never serves one user's data to the
  // next person. Derived from the user id now that the token itself is unreadable.
  const fingerprint = computed(() => fingerprintFromUser(user.value))

  // Accept either { user } (the new explicit shape) or a flat payload
  // carrying a top-level id (login/refresh responses still spread the
  // payload for API clients). Any `token` field is ignored, the cookie
  // is the session now.
  function saveSession(data) {
    const next = data?.user || (data && data.id ? data : null)
    if (!next) {
      throw new Error('Cannot save a session without a user identity')
    }
    // Wipe any cached responses owned by the previous identity before
    // swapping in the new one. Keeps disk usage bounded across sign-in/out
    // cycles on a shared device, even though cache keys are per-fingerprint.
    idbClear().catch(() => {})
    sessionGeneration += 1
    if (user.value?.id !== next.id) clearPendingNativeNavigation()?.catch(() => {})
    user.value = next
    cacheIdentity(next)
    adoptAccountLocale()
  }

  function clearSession() {
    clearPendingNativeNavigation()?.catch(() => {})
    sessionGeneration += 1
    user.value = null
    cacheIdentity(null)
    // Clear the httpOnly cookie server-side since JS can't delete it.
    // Fire-and-forget with keepalive so it still completes even if the
    // caller navigates away (hard redirect to /login) in the same tick.
    try {
      fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
      }).catch(() => {})
    } catch { /* navigation already tore down fetch, cookie still clears server-side */ }
    try { sessionStorage.clear() } catch { /* private mode */ }
    // Belt-and-braces: drop every cached API payload so the next user
    // on a shared device can't be served the previous user's data.
    idbClear().catch(() => {})
  }

  // Rehydrate identity from the httpOnly session cookie on app boot.
  // Never throws, so boot can't be blocked.
  //
  // Three outcomes, and the third one used to be conflated with the
  // second:
  //   * 2xx           -> that's who you are. Refresh the cache.
  //   * 401 / 403     -> you really are anonymous (no cookie, expired,
  //                      revoked). Drop the cache.
  //   * anything else -> we couldn't ask. Offline, or the server is
  //                      having a moment. Fall back to the last identity
  //                      we cached, because a mid-meet refresh on dying
  //                      venue wifi must not evict the operator to a
  //                      login page they have no way of using. The cookie
  //                      is still in the jar; the first request that
  //                      reaches the server settles it either way.
  async function fetchMe() {
    const generation = sessionGeneration
    try {
      const res = await fetch('/api/auth/me', { credentials: 'same-origin' })
      if (!res.ok || generation !== sessionGeneration) discardResponseBody(res)
      if (generation !== sessionGeneration) return
      if (res.ok) {
        const body = await res.json().catch(() => null)
        if (generation !== sessionGeneration) return
        if (user.value?.id !== body?.user?.id) {
          sessionGeneration += 1
          clearPendingNativeNavigation()?.catch(() => {})
        }
        user.value = body?.user || null
        cacheIdentity(user.value)
        return
      }
      if (res.status === 401 || res.status === 403) {
        sessionGeneration += 1
        clearPendingNativeNavigation()?.catch(() => {})
        user.value = null
        cacheIdentity(null)
        return
      }
      user.value = readCachedIdentity()
    } catch {
      // Network unreachable. Same reasoning as a 5xx.
      if (generation !== sessionGeneration) return
      user.value = readCachedIdentity()
    }
  }

  // Set by the switcher while signed out, read once by adoptAccountLocale.
  const PICKED_LOCALE_KEY = 'dhq_locale_picked'
  function notePickedLocale(code) {
    try { sessionStorage.setItem(PICKED_LOCALE_KEY, code) } catch { /* private mode */ }
  }

  // users.locale is the language server-side mail goes out in (receipts,
  // fines, a verify link an admin resends), and nothing ever set it: the
  // switcher only wrote localStorage, so all of that went out in English.
  // Now a switch made while signed in is saved to the account.
  async function saveLocale(code) {
    if (!user.value || !code) return
    const generation = sessionGeneration
    try {
      await apiFetch('/api/users/me/locale', { method: 'POST', body: JSON.stringify({ locale: code }) })
      requireCurrentSession(generation)
      user.value = { ...user.value, locale: code }
      cacheIdentity(user.value)
    } catch { /* best effort, the UI has already switched */ }
  }

  // On boot and on sign-in. The account's language follows the person to
  // a new device. One picked on this device just before signing in (the
  // login page has a switcher, see LocaleSwitcher) wins and gets saved,
  // and an account with none yet takes whatever this device is showing.
  // Never rejects: main.js awaits it before mounting.
  async function adoptAccountLocale() {
    if (!user.value) return
    let picked = null
    try {
      picked = sessionStorage.getItem(PICKED_LOCALE_KEY)
      sessionStorage.removeItem(PICKED_LOCALE_KEY)
    } catch { /* private mode */ }
    const account = user.value.locale || null
    if (picked && picked !== account) { saveLocale(picked); return }
    if (!account) { saveLocale(currentLocale()); return }
    if (account !== currentLocale()) {
      try { await setLocale(account) } catch { /* keep what's showing */ }
    }
  }

  function hasRole(role) {
    if (!user.value) return false
    if (user.value.is_system_admin) return true
    return (user.value.org_roles ?? []).includes(role)
  }

  function hasAnyRole(roles) {
    return roles.some(r => hasRole(r))
  }

  // A parent who signs up purely to pay for their child holds no role
  // beyond 'spectator' (that's all registration grants), so role checks
  // on their own would lock them out of the very pages they came for.
  // The server sets this on the login response and /api/auth/me. It
  // gates UI only; every payment endpoint re-checks the guardian link.
  const hasDependents = computed(() => Boolean(user.value?.has_dependents))

  // Clubs this user admins, [{ id, name }], from the login response and
  // /api/auth/me. In a country with no federation on DivingHQ that's how
  // someone runs their club's meets without an org role. UI gating only,
  // the server checks club_admins itself on every club-scoped route.
  const clubAdminOf = computed(() => user.value?.club_admin_of || [])
  // The club this person belongs to (users.club_id), from the same two
  // bodies: { id, name, short_code, status } or null when they're in none.
  // undefined while signed out or when the body predates the field, so a
  // reader can tell "no club" from "don't know". A 'pending' status is a
  // club still waiting for its federation (migration 096), not one joined.
  const memberClub = computed(() => {
    const u = user.value
    if (!u || !('club_id' in u)) return undefined
    if (!u.club_id) return null
    return { id: u.club_id, name: u.club_name, short_code: u.club_short_code, status: u.club_status }
  })
  const isClubAdmin = computed(() => clubAdminOf.value.length > 0)
  // Same for regions (states / provinces, migration 088).
  const regionAdminOf = computed(() => user.value?.region_admin_of || [])
  const isRegionAdmin = computed(() => regionAdminOf.value.length > 0)
  // Filed a claim on a country or region (lib/claims.js). A claimant is
  // a plain spectator until it's approved, so without this the Claims
  // page would be missing from their nav. UI only, like the two above.
  const hasClaim = computed(() => Boolean(user.value?.has_claim))
  // A club this user started that's still waiting for its federation
  // (migration 096): { id, name, org_name } or null. Drives the founder's
  // dashboard notice; /api/auth/me refreshes it, so it clears on its own
  // once the club is decided.
  const pendingClub = computed(() => user.value?.pending_club || null)

  function getHeaders() {
    // No Authorization header any more, the httpOnly session cookie
    // carries the credential and rides along on every same-origin
    // request. Still need Content-Type set for JSON bodies though.
    return { 'Content-Type': 'application/json', 'Accept-Language': currentLocale() }
  }

  // A 401 doesn't always mean the session is gone. Change password, the
  // 2FA confirm/disable pair, delete account, claim past entries and the
  // referee's credential sign-off all answer 401 for "the password or
  // code you typed is wrong", and the sign-off one fires on the
  // OPERATOR's laptop mid-meet (every 2FA referee's first try gets a
  // 401 needs_totp). So before throwing anyone out we ask /api/auth/me
  // whether the cookie still works. Concurrent 401s share one probe.
  // If the probe can't reach the server we keep the session, same call
  // fetchMe() makes: the next request that gets through settles it.
  let sessionProbe = null
  function sessionIsDead(generation) {
    if (!sessionProbe || sessionProbe.generation !== generation) {
      const probe = { generation }
      probe.result = fetch('/api/auth/me', { credentials: 'same-origin' })
        .then((r) => {
          discardResponseBody(r)
          return r.status === 401 || r.status === 403
        })
        .catch(() => false)
        .finally(() => { if (sessionProbe === probe) sessionProbe = null })
      sessionProbe = probe
    }
    return sessionProbe.result
  }

  function requireCurrentSession(generation) {
    if (generation !== sessionGeneration) {
      throw Object.assign(new Error(uiText("Account changed while the request was in progress")), { code: 'session_changed' })
    }
  }

  async function apiFetch(url, options = {}) {
    const generation = sessionGeneration
    const res = await fetch(url, {
      ...options,
      // Send the session cookie on every request.
      credentials: 'same-origin',
      headers: { ...getHeaders(), ...(options.headers ?? {}) },
    })
    requireCurrentSession(generation)
    // Someone changed this person's roles and the server just rebuilt
    // their session to match. Reload who we think they are, so a judge
    // who got approved sees the judge screens without signing in again.
    if (res.headers?.get?.('X-DivingHQ-Session') === 'refreshed' && isLoggedIn.value) {
      fetchMe().catch(() => {})
    }
    // 401 with a dead cookie (expired or revoked): clear the session so
    // the router guard sends the user back to /login instead of every
    // page throwing red errors. Skip it for viewers who weren't signed in
    // to begin with, a 401 there just means a public endpoint is
    // genuinely refusing them, not a session-expiry signal. The second
    // isLoggedIn check is for a sibling request that already cleared it
    // while we were waiting on the probe.
    const dead = res.status === 401 && isLoggedIn.value && await sessionIsDead(generation)
    // A previous account's probe must never clear the next account's cookie.
    requireCurrentSession(generation)
    if (dead && isLoggedIn.value) {
      clearSession()
      if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
        window.location.href = '/login'
      }
    }
    if (!res.ok) {
      // Clearing a genuinely expired session above changes the generation too;
      // only a further identity change while reading this error supersedes it.
      const errorGeneration = sessionGeneration
      const body = await res.json().catch(() => ({}))
      requireCurrentSession(errorGeneration)
      if (res.status === 403 && body.code === 'totp_required' && user.value) {
        user.value = { ...user.value, totp_required: true }
      }
      // A write refused because the server just went into maintenance mode.
      // The banner is driven by the features store, which only reloads at
      // boot, so flip it here: this is usually the first a non-admin hears of
      // it, and it explains the error they're about to see. Imported lazily to
      // keep the store graph acyclic.
      if (res.status === 503 && body.code === 'maintenance') {
        import('@/stores/features').then(({ useFeaturesStore }) => {
          useFeaturesStore().apply('maintenance', true)
        })
      }
      // status and code ride along so a caller can tell "you may not"
      // (403) from "that didn't work" without matching on English text.
      // So does the rest of the body: the server hangs structured detail
      // off errors (violations[] from the dive-list validator, needs_totp
      // from the referee sign-off) and callers branch on it. Only fields
      // the Error doesn't already have, so a body can't clobber status.
      const err = new Error(body?.error || res.statusText)
      err.status = res.status
      err.body = body
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        for (const [k, v] of Object.entries(body)) {
          if (!(k in err)) err[k] = v
        }
      }
      throw err
    }
    // 204 (DELETE /api/dive-directory/:id) and the odd empty 200 have no
    // body to parse. res.json() threw on those AFTER the write had
    // landed, so the caller reported a failure and skipped its refresh.
    if (res.status === 204) return null
    const text = await res.text()
    requireCurrentSession(generation)
    return text ? JSON.parse(text) : null
  }

  // Stale-while-revalidate variant of apiFetch. Wraps idbCache's
  // cachedFetch so authenticated reads can serve a cached copy instantly
  // and refresh on the side. Returns { data, fromCache, age }.
  // Per-user cache fingerprint gets passed in explicitly now that the
  // token isn't readable from the Authorization header.
  async function cachedApiFetch(url, opts = {}) {
    const generation = sessionGeneration
    const { cache = {}, ...fetchInit } = opts
    return cachedFetch(url, {
      ...fetchInit,
      credentials: 'same-origin',
      headers: { ...getHeaders(), ...(fetchInit.headers ?? {}) },
    }, {
      ...cache,
      fingerprint: fingerprint.value,
      isCurrent: () => generation === sessionGeneration,
    })
  }

  // "Referee", "Club Admin", "Org Admin · Diver": what this person does
  // here, in their language. See src/lib/roleLabels.js for why it isn't
  // just org_roles. Follows a locale switch, since t reads the locale.
  const roleLine = computed(() => roleLabels(user.value, i18n.global.t).join(' · '))

  return {
    user, isLoggedIn, fingerprint, hasDependents, memberClub, clubAdminOf, isClubAdmin,
    regionAdminOf, isRegionAdmin, hasClaim, pendingClub,
    saveSession, clearSession, fetchMe,
    saveLocale, adoptAccountLocale, notePickedLocale,
    hasRole, hasAnyRole, getHeaders,
    apiFetch, cachedApiFetch,
    roleLine,
  }
})
