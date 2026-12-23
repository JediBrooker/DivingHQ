<script setup>
import { uiText } from '../../lib/copy.js'
/* SignoffModal, referee dive-order sign-off, extracted from
 * the old all-in-one ControlView (Cut 2 + Cut 3). Four paths: push to the
 * referee's device, 6-digit handoff code (+ QR), referee
 * credentials at this device, and the manager-attests fallback
 * (hidden and refused server-side when enforce_referee_signoff).
 *
 * Lifecycle contract: the parent mounts this with v-if, so a
 * fresh mount = a fresh modal session (mode reset to 'push',
 * no pending request). The referee_signoff_response socket
 * listener here only settles the request this session is waiting
 * on. Closing the dialog leaves that request open on the server
 * (the checklist shows who it's waiting on), and SetupStage keeps
 * listening for an approval after this unmounts. Cancel withdraws
 * it on the server instead (cancelPending).
 *
 * The socket message reaches us through our own user room (the
 * event's room is only joined once the event is Live, and sign-off
 * comes before that). While a request is pending we also ask the
 * server where it stands every few seconds and on reconnect, so an
 * answer that landed while the socket was down still closes this.
 *
 * State boundary: everything about the in-flight sign-off is
 * OWNED here. A successful sign-off emits `signed-off` with the
 * event-row patch, and SetupStage merges it into the event.
 */
import { ref, computed, watch, onUnmounted } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useSocket } from '@/composables/useSocket'
import { useSocketEvent } from '@/composables/useSocketEvent'
import { confirmAction } from '@/composables/useConfirm'
import BaseModal from '@/components/BaseModal.vue'
import ModalHeader from '@/components/control/ModalHeader.vue'

const props = defineProps({
  event: { type: Object, required: true },
})
const emit = defineEmits(['close', 'signed-off'])

const auth = useAuthStore()
const socket = useSocket()

const signoffMode        = ref('push')   // 'push' | 'code' | 'credential' | 'manager'
const signoffReferees    = ref([])
const signoffPickedRefId = ref('')
const signoffWaiting     = ref(null)     // push: { request_id, expires_at, referee_name }
const signoffCode        = ref(null)     // code: { request_id, code, expires_at, referee_name }
const signoffError       = ref('')
const credUsername       = ref('')
const credPassword       = ref('')
const credCode           = ref('')
const credNeedsTotp      = ref(false)
const busy               = ref(false)

// Whether the simple manager-attests path is allowed for the
// current event. Server enforces this too, we're just hiding the
// tab when the event was created with enforce_referee_signoff = TRUE.
const enforceSignoff = computed(() =>
  !!props.event?.enforce_referee_signoff
)

function close() {
  signoffWaiting.value = null
  signoffCode.value = null
  signoffError.value = ''
  emit('close')
}

// Withdraw the request we're waiting on without closing, so the operator
// can try another way. This used to only forget it here: the referee's
// phone kept its Approve / Deny, and an Approve there still signed the
// order off while this dialog had moved on and never heard (it drops
// answers for a request it isn't waiting on). The server withdraws it
// now, the referee's devices drop the banner, and a late Approve is
// refused, so Cancel means the same on both screens. If the referee got
// there before the Cancel did, the server says so and that answer stands.
async function cancelPending() {
  const requestId = pendingRequestId.value
  const refereeName =
    signoffWaiting.value?.referee_name || signoffCode.value?.referee_name || uiText('The referee')
  signoffWaiting.value = null
  signoffCode.value = null
  signoffError.value = ''
  if (!requestId || !props.event) return
  try {
    const r = await auth.apiFetch(
      `/api/events/${props.event.id}/dive-order/sign-off/request/${requestId}/cancel`,
      { method: 'POST' },
    )
    if (r?.status === 'approved') {
      emit('signed-off', { dive_order_signed_off_at: new Date().toISOString() })
      close()
    } else if (r?.status === 'declined') {
      signoffError.value = uiText('{0} had already declined the request.', refereeName)
    }
  } catch (err) {
    signoffError.value = uiText('Couldn\'t withdraw the request ({0}). If {1} approves it, it still counts.', err.message, refereeName)
  }
}

// Pull the referee list once when the modal opens (= mounts).
// Best-effort, if it fails the modal still works via the
// credential tab.
;(async () => {
  try {
    signoffReferees.value = await auth.apiFetch(
      `/api/events/${props.event.id}/referees`,
    )
  } catch {
    signoffReferees.value = []
  }
})()

async function sendSignoffPush() {
  if (!props.event || !signoffPickedRefId.value) return
  signoffError.value = ''
  busy.value = true
  try {
    const r = await auth.apiFetch(
      `/api/events/${props.event.id}/dive-order/sign-off/request`,
      {
        method: 'POST',
        body: JSON.stringify({ referee_id: signoffPickedRefId.value }),
      },
    )
    const refRow = signoffReferees.value.find(x => x.id === signoffPickedRefId.value)
    signoffWaiting.value = {
      request_id: r.request_id,
      expires_at: r.expires_at,
      referee_name: refRow?.full_name || uiText('the referee'),
    }
  } catch (err) {
    signoffError.value = err.message
  } finally {
    busy.value = false
  }
}

async function submitCredentialSignoff() {
  if (!props.event) return
  signoffError.value = ''
  busy.value = true
  try {
    const body = {
      username: credUsername.value.trim(),
      password: credPassword.value,
    }
    if (credNeedsTotp.value && credCode.value) body.code = credCode.value.trim()
    await auth.apiFetch(
      `/api/events/${props.event.id}/dive-order/sign-off/credential`,
      { method: 'POST', body: JSON.stringify(body) },
    )
    // Server already stamped the sign-off in the same transaction,
    // we just mirror it locally so the workflow button flips green
    // right away.
    emit('signed-off', {
      dive_order_signed_off_at: new Date().toISOString(),
    })
    close()
  } catch (err) {
    // Server signals "TOTP required" by returning needs_totp:true.
    // Surface the second-factor field rather than a vague 401.
    const msg = err.message || ''
    if (/totp/i.test(msg) || /code/i.test(msg)) {
      credNeedsTotp.value = true
      signoffError.value = credCode.value
        ? uiText('Invalid TOTP code')
        : uiText('TOTP code required')
    } else {
      signoffError.value = msg || uiText('Sign-off failed')
    }
  } finally {
    busy.value = false
  }
}

// The request (push or code) we're waiting on, if any. Only one is
// active at a time per modal session.
const pendingRequestId = computed(
  () => signoffWaiting.value?.request_id || signoffCode.value?.request_id || null,
)

// One place for an answer to land, whichever way it came (socket or
// the status check). The id check keeps a late or duplicate answer
// from acting twice or on a request we've moved on from.
function settle(requestId, status, { by = null, at = null } = {}) {
  if (!requestId || requestId !== pendingRequestId.value) return
  if (status === 'pending') return
  const refereeName =
    signoffWaiting.value?.referee_name || signoffCode.value?.referee_name || uiText('The referee')
  if (status === 'approved') {
    emit('signed-off', {
      dive_order_signed_off_at: at || new Date().toISOString(),
      dive_order_signed_off_by: by,
    })
    close()
    return
  }
  signoffError.value = status === 'declined'
    ? uiText('{0} declined the request.', refereeName)
    : uiText('The request closed before {0} answered: it ran out or another one replaced it. Send a new one.', refereeName)
  signoffWaiting.value = null
  signoffCode.value = null
}

// Server broadcast when the referee taps Approve/Deny on their
// device, AND when they type a Cut 3 handoff code on their own
// /sign-off-codes page (server fires the same broadcast).
function onRefereeSignoffResponse(data) {
  settle(data?.request_id, data?.decision, { by: data?.by_user_id })
}
useSocketEvent(socket, 'referee_signoff_response', onRefereeSignoffResponse)

// The status check. Quiet on failure, the next tick tries again.
async function checkPending() {
  const id = pendingRequestId.value
  if (!id || !props.event) return
  try {
    const r = await auth.apiFetch(
      `/api/events/${props.event.id}/dive-order/sign-off/request/${id}`,
    )
    settle(r?.request_id, r?.status, {
      by: r?.dive_order_signed_off_by, at: r?.dive_order_signed_off_at,
    })
  } catch { /* try again next tick */ }
}

const POLL_MS = 3000
let pollTimer = null
function stopPolling() {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
}
watch(pendingRequestId, (id) => {
  stopPolling()
  if (id) pollTimer = setInterval(checkPending, POLL_MS)
})
onUnmounted(stopPolling)
// Back from a wifi drop: ask straight away rather than on the next tick.
useSocketEvent(socket, 'connect', checkPending)

// Cut 3: ask the server for a 6-digit handoff code for the
// chosen referee. Display it; the referee types it on their own
// /sign-off-codes page on their already-signed-in device.
async function generateSignoffCode() {
  if (!props.event || !signoffPickedRefId.value) return
  signoffError.value = ''
  busy.value = true
  try {
    const r = await auth.apiFetch(
      `/api/events/${props.event.id}/dive-order/sign-off/code`,
      {
        method: 'POST',
        body: JSON.stringify({ referee_id: signoffPickedRefId.value }),
      },
    )
    const refRow = signoffReferees.value.find(x => x.id === signoffPickedRefId.value)
    signoffCode.value = {
      request_id:  r.request_id,
      code:        r.code,
      expires_at:  r.expires_at,
      qr_data_url: r.qr_data_url || null,
      deep_link:   r.deep_link   || null,
      referee_name: refRow?.full_name || uiText('the referee'),
    }
  } catch (err) {
    signoffError.value = err.message
  } finally {
    busy.value = false
  }
}

// Manager-attests path. Fires the simple endpoint (which the
// server refuses if the event has enforce_referee_signoff = TRUE).
// Hidden in the UI under the same condition. This is just the
// belt-and-braces server check, just in case.
async function managerAttestSignoff() {
  if (!props.event) return
  if (!await confirmAction({
    title: uiText('Sign off as meet manager?'),
    body:  uiText('Use this fallback only when you\'ve already confirmed the dive order with the referee verbally.'),
    consequences: [
      uiText('Your name ({0}) is recorded against the event audit trail', auth.user?.full_name || 'manager'),
      uiText('The referee can countersign later if your federation requires it'),
    ],
    confirmLabel: uiText('Attest sign-off'),
    confirmKind:  'warn',
  })) return
  busy.value = true
  try {
    const r = await auth.apiFetch(
      `/api/events/${props.event.id}/dive-order/sign-off`,
      { method: 'POST' },
    )
    emit('signed-off', {
      dive_order_signed_off_at: r.dive_order_signed_off_at || new Date().toISOString(),
      dive_order_signed_off_by: r.dive_order_signed_off_by,
    })
    close()
  } catch (err) {
    signoffError.value = err.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <BaseModal max-width="540px" @close="close">
    <template #default="{ titleId }">
      <ModalHeader :title-id="titleId" :title="$msg('Referee Sign-Off')" :subtitle="event?.name" @close="close" />
      <div class="lb-body">
      <!-- Enforcement banner: visible when the event was created
           with enforce_referee_signoff = TRUE so the operator
           understands why the manager-attests tab isn't there. -->
      <div v-if="enforceSignoff" class="signoff-enforced-banner">
        {{ $msg('🔒 Referee sign-off is enforced for this event. Only the referee\'s own approval — push, code, or credential — counts.') }}
      </div>

      <!-- Tab strip: push (primary), Cut 3 code, credential
           (fallback at this device), and the manager-attests
           shortcut (hidden when sign-off is enforced). -->
      <div class="signoff-tabs">
        <button :class="['signoff-tab', signoffMode === 'push' ? 'is-active' : '']"
                @click="signoffMode = 'push'; signoffError = ''"
                :disabled="!!signoffWaiting || !!signoffCode"
                v-tip="(!!signoffWaiting || !!signoffCode)
                  ? $msg('A request is already pending — close it (Cancel) before switching modes')
                  : $msg('Push a notification to the referee’s phone for them to approve')">
          {{ $msg('📱 Send to referee\'s device') }}
        </button>
        <button :class="['signoff-tab', signoffMode === 'code' ? 'is-active' : '']"
                @click="signoffMode = 'code'; signoffError = ''"
                :disabled="!!signoffWaiting || !!signoffCode"
                v-tip="(!!signoffWaiting || !!signoffCode)
                  ? $msg('A request is already pending — close it (Cancel) before switching modes')
                  : $msg('Generate a 6-digit code + QR for the referee to enter on their phone')">
          {{ $msg('🔢 Code on referee\'s device') }}
        </button>
        <button :class="['signoff-tab', signoffMode === 'credential' ? 'is-active' : '']"
                @click="signoffMode = 'credential'; signoffError = ''"
                :disabled="!!signoffWaiting || !!signoffCode"
                v-tip="(!!signoffWaiting || !!signoffCode)
                  ? $msg('A request is already pending — close it (Cancel) before switching modes')
                  : $msg('Hand the laptop to the referee — they sign in with their own credentials')">
          {{ $msg('🔐 Sign at this device') }}
        </button>
        <button v-if="!enforceSignoff"
                :class="['signoff-tab', signoffMode === 'manager' ? 'is-active' : '']"
                @click="signoffMode = 'manager'; signoffError = ''"
                :disabled="!!signoffWaiting || !!signoffCode">
          {{ $msg('✓ I\'ll attest') }}
        </button>
      </div>

      <!-- Push path -->
      <div v-if="signoffMode === 'push'" class="signoff-pane">
        <p class="hint">
          {{ $msg('Pick the referee — they\'ll get a push notification on their phone / laptop with Approve / Deny buttons. The request times out after 5 minutes. If they can\'t get the notification, switch to the other tab to sign on this device.') }}
        </p>
        <template v-if="!signoffWaiting">
          <div v-if="!signoffReferees.length" class="empty-mini">
            {{ $msg('No referees in this org yet. Use the credential tab instead.') }}
          </div>
          <select v-else class="select" v-model="signoffPickedRefId" :disabled="busy">
            <option value="">{{ $msg('— Pick a referee —') }}</option>
            <option v-for="r in signoffReferees" :key="r.id" :value="r.id">
              {{ r.full_name }}
            </option>
          </select>
          <div class="signoff-actions">
            <button class="btn btn-primary"
                    :disabled="busy || !signoffPickedRefId"
                    v-tip="!signoffPickedRefId ? $msg('Select a referee from the list above first') : ''"
                    @click="sendSignoffPush">
              {{ busy ? $msg('Sending…') : $msg('Send sign-off request') }}
            </button>
          </div>
        </template>
        <div v-else class="signoff-waiting">
          <div class="signoff-waiting-pulse">●</div>
          {{ $msg('Waiting for') }} {{ signoffWaiting.referee_name }} {{ $msg('to approve…') }}
          <div class="signoff-waiting-hint">
            {{ $msg('Not getting through? Cancel and try another way.') }}
          </div>
          <div class="signoff-actions signoff-actions-center">
            <button type="button" class="btn btn-ghost" @click="cancelPending">{{ $msg('Cancel request') }}</button>
          </div>
        </div>
      </div>

      <!-- Code path (Cut 3) -->
      <div v-else-if="signoffMode === 'code'" class="signoff-pane">
        <p class="hint">
          {{ $msg('Pick the referee. Server generates a 6-digit code; read it to the referee, who types it on their own device at') }}
          <code>/sign-off-codes</code>{{ $msg('. The code is good for 5 minutes.') }}
        </p>
        <template v-if="!signoffCode">
          <div v-if="!signoffReferees.length" class="empty-mini">
            {{ $msg('No referees in this org yet.') }}
          </div>
          <select v-else class="select" v-model="signoffPickedRefId" :disabled="busy">
            <option value="">{{ $msg('— Pick a referee —') }}</option>
            <option v-for="r in signoffReferees" :key="r.id" :value="r.id">
              {{ r.full_name }}
            </option>
          </select>
          <div class="signoff-actions">
            <button class="btn btn-primary"
                    :disabled="busy || !signoffPickedRefId"
                    v-tip="!signoffPickedRefId ? $msg('Select a referee from the list above first') : ''"
                    @click="generateSignoffCode">
              {{ busy ? $msg('Generating…') : $msg('Generate code') }}
            </button>
          </div>
        </template>
        <div v-else class="signoff-code-display">
          <div class="signoff-code-label">{{ $msg('Show this to') }} {{ signoffCode.referee_name }}</div>
          <!-- Two-column hand-off: QR on the left, typeable code
               on the right. Whichever the referee can use first
               wins, both feed the same /sign-off/code/verify
               endpoint, so this panel updates the moment either
               path completes. The QR encodes the same code as a
               deep link into /sign-off-codes, scan-then-tap is
               faster than dictating six digits across a venue. -->
          <div class="signoff-code-grid">
            <div v-if="signoffCode.qr_data_url" class="signoff-code-qr-block">
              <img
                class="signoff-code-qr"
                :src="signoffCode.qr_data_url"
                :alt="$msg('QR code for referee sign-off')"
              />
              <div class="signoff-code-qr-caption">{{ $msg('Scan to sign off') }}</div>
            </div>
            <div class="signoff-code-divider" v-if="signoffCode.qr_data_url">{{ $msg('or') }}</div>
            <div class="signoff-code-text-block">
              <div class="signoff-code-value">{{ signoffCode.code }}</div>
              <div class="signoff-code-text-caption">{{ $msg('Enter at') }} <code>/sign-off-codes</code></div>
            </div>
          </div>
          <div class="signoff-code-hint">
            {{ $msg('This panel updates the moment') }} {{ signoffCode.referee_name }} {{ $msg('confirms — by scan or by code.') }}
          </div>
          <div class="signoff-actions signoff-actions-center">
            <button type="button" class="btn btn-ghost" @click="cancelPending">{{ $msg('Cancel code') }}</button>
          </div>
        </div>
      </div>

      <!-- Manager-attests path. Hidden in template when enforced;
           server gate refuses too. -->
      <div v-else-if="signoffMode === 'manager'" class="signoff-pane">
        <p class="hint">
          {{ $msg('You\'re attesting that you\'ve already confirmed the dive order with the referee verbally. Your name is what gets stamped on the audit trail — pick this only when you\'ve genuinely got the referee\'s go-ahead.') }}
        </p>
        <div class="signoff-actions">
          <button class="btn btn-primary"
                  :disabled="busy"
                  @click="managerAttestSignoff">
            {{ busy ? $msg('Recording…') : $msg('I\'ll attest — sign off') }}
          </button>
        </div>
      </div>

      <!-- Credential path -->
      <div v-else class="signoff-pane">
        <p class="hint">
          {{ $msg('Hand the laptop to the referee. They sign in with their own username + password (and TOTP if enabled). Your manager session stays put.') }}
        </p>
        <div class="cred-fields">
          <div class="field">
            <label class="label">{{ $msg('Referee username') }}</label>
            <input class="input" type="text" v-model="credUsername"
                   autocomplete="off" :disabled="busy">
          </div>
          <div class="field">
            <label class="label">{{ $msg('Password') }}</label>
            <!-- current-password (not new-password): this is a re-auth
                 prompt for an EXISTING referee account, not a new-account
                 creation form. iOS Safari only surfaces AutoFill on
                 current-password fields; new-password suppresses it and
                 forces manual entry of a (usually complex) referee
                 password on a borrowed device mid-meet. -->
            <input class="input" type="password" v-model="credPassword"
                   autocomplete="current-password" :disabled="busy">
          </div>
          <div v-if="credNeedsTotp" class="field">
            <label class="label">{{ $msg('TOTP / recovery code') }}</label>
            <input class="input" type="text" v-model="credCode"
                   autocomplete="one-time-code" inputmode="numeric"
                   :disabled="busy">
          </div>
        </div>
        <div class="signoff-actions">
          <button class="btn btn-primary"
                  :disabled="busy || !credUsername.trim() || !credPassword"
                  v-tip="!credUsername.trim() ? $msg('Enter the referee’s username')
                    : (!credPassword ? $msg('Enter the referee’s password') : '')"
                  @click="submitCredentialSignoff">
            {{ busy ? $msg('Verifying…') : $msg('Sign off') }}
          </button>
        </div>
      </div>

      <div v-if="signoffError" class="msg msg-error">{{ signoffError }}</div>
    </div>
    </template>
  </BaseModal>
</template>

<style scoped>
/* P1: reduced-motion guard (tracked per-file by the P0 scanner;
   reinforces the global guard in app.css). */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
  }
}
/* Sign-off styles, only used by this modal. */
.signoff-tabs {
  display: flex; gap: 0.4rem; margin-bottom: 1rem;
  border-bottom: 1px solid var(--border);
}
.signoff-tab {
  flex: 1; padding: 0.6rem 0.8rem; cursor: pointer;
  background: transparent; border: none;
  font-family: var(--font-display); font-size: 12px; font-weight: 700;
  letter-spacing: 0.06em; color: var(--text-3);
  border-bottom: 2px solid transparent; margin-bottom: -1px;
  transition: color 0.15s ease, border-color 0.15s ease;
}
.signoff-tab:hover:not(:disabled) { color: var(--text-2); }
.signoff-tab.is-active { color: var(--cyan); border-bottom-color: var(--cyan); }
.signoff-tab:disabled { opacity: 0.5; cursor: not-allowed; }
.signoff-pane { padding: 0.4rem 0; }
.signoff-pane .hint { color: var(--text-3); font-size: 12.5px; line-height: 1.6; margin-bottom: 1rem; }
.signoff-pane .select { width: 100%; }
.cred-fields { display: flex; flex-direction: column; gap: 0.7rem; margin-bottom: 1rem; }
.signoff-actions { display: flex; justify-content: flex-end; margin-top: 1rem; }
.signoff-actions-center { justify-content: center; }
.signoff-waiting {
  text-align: center; padding: 2rem 1rem; color: var(--amber);
  font-family: var(--font-sans); font-size: 14px; font-style: normal;
}
.signoff-waiting-pulse {
  font-size: 28px; line-height: 1;
  animation: signoff-pulse 1.5s ease-in-out infinite;
  margin-bottom: 0.5rem;
}
.signoff-waiting-hint {
  margin-top: 0.7rem; font-size: 11.5px; color: var(--text-3);
  font-style: normal;
}
/* Cut 3 code display: QR on the left, big monospace digits on
   the right. Two-column flex with a vertical "or" divider in
   between, collapses to a vertical stack on narrow modals. */
.signoff-code-display {
  text-align: center; padding: 1.2rem 0.5rem;
}
.signoff-code-label {
  font-family: var(--font-display); font-size: 11px; font-weight: 700;
  letter-spacing: 0.18em; text-transform: uppercase; color: var(--text-3);
  margin-bottom: 0.9rem;
}
.signoff-code-grid {
  display: flex; align-items: center; justify-content: center;
  gap: 1.2rem; flex-wrap: wrap;
  margin-bottom: 1rem;
}
.signoff-code-qr-block,
.signoff-code-text-block {
  display: flex; flex-direction: column; align-items: center;
  gap: 0.4rem;
}
/* The QR <img> is rendered server-side at 256×256 px; constrain
   here so it sits comfortably inside the modal but stays large
   enough to scan from across a venue. White background keeps
   the QR contrast readable on the modal's dark surface. */
.signoff-code-qr {
  width: 180px; height: 180px;
  background: #fff; padding: 8px;
  border-radius: 6px;
  box-shadow: 0 0 0 1px var(--border);
}
.signoff-code-qr-caption,
.signoff-code-text-caption {
  font-family: var(--font-display); font-size: 10px; font-weight: 700;
  letter-spacing: 0.14em; text-transform: uppercase; color: var(--text-3);
}
.signoff-code-text-caption code {
  background: var(--bg-3); padding: 0.05rem 0.35rem;
  border-radius: 3px; font-size: 10px;
  font-family: var(--font-mono); color: var(--text-2);
  letter-spacing: 0;
}
.signoff-code-divider {
  font-family: var(--font-display); font-size: 11px; font-weight: 700;
  letter-spacing: 0.18em; text-transform: uppercase; color: var(--text-3);
  padding: 0 0.5rem;
}
.signoff-code-value {
  font-family: var(--font-mono); font-size: 44px; font-weight: 800;
  letter-spacing: 0.18em; color: var(--cyan); line-height: 1;
}
.signoff-code-hint {
  font-size: 11.5px; color: var(--text-3); line-height: 1.5;
}
.signoff-code-hint code {
  background: var(--bg-3); padding: 0.05rem 0.35rem;
  border-radius: 3px; font-size: 11px;
}
.signoff-enforced-banner {
  background: rgba(245, 158, 11, 0.08);
  border: 1px solid rgba(245, 158, 11, 0.4);
  color: var(--amber);
  border-radius: 4px; padding: 0.6rem 0.8rem;
  font-size: 12.5px; line-height: 1.45;
  margin-bottom: 0.8rem;
}
@keyframes signoff-pulse {
  0%, 100% { opacity: 0.4; transform: scale(1); }
  50%      { opacity: 1;   transform: scale(1.15); }
}

/* The lb-* modal frame comes from BaseModal.vue plus the global
   lb-header/lb-title/lb-event/lb-body in src/styles/lb-modal.css. */
</style>
