<script setup>
// Shared by voluntary account settings and mandatory privileged enrolment.
import { onMounted, ref } from 'vue'
import { uiText } from '@/lib/copy'
import { useAuthStore } from '@/stores/auth'
const auth = useAuthStore()
const props = defineProps({ required: Boolean })
const emit = defineEmits(['close'])
const tfaStage = ref('idle') // idle | setup | disable
const tfaStatus = ref(null) // { enabled, recovery_codes_remaining }
const tfaSetup = ref(null) // { base32, qr_data_url, recovery_codes[] }
const tfaCode = ref('') // 6-digit input
const tfaPassword = ref('') // for disable flow
const tfaError = ref('')
const tfaBusy = ref(false)
const tfaToast = ref('') // success message

onMounted(refreshTfaStatus)
function closeTfa() {
  if (props.required) {
    auth.clearSession()
    window.location.assign('/login')
  } else emit('close')
}
async function refreshTfaStatus() {
  try {
    tfaStatus.value = await auth.apiFetch('/api/auth/2fa/status')
  } catch (err) {
    tfaError.value = err.message || uiText('Could not load 2FA status')
  }
}
async function startTfaSetup() {
  tfaError.value = ''
  tfaBusy.value = true
  try {
    tfaSetup.value = await auth.apiFetch('/api/auth/2fa/setup', { method: 'POST' })
    tfaStage.value = 'setup'
    tfaCode.value = ''
  } catch (err) {
    tfaError.value = err.message || uiText('Could not start 2FA setup')
  } finally {
    tfaBusy.value = false
  }
}
async function confirmTfaSetup() {
  tfaError.value = ''
  if (!/^\d{6}$/.test(tfaCode.value)) {
    tfaError.value = uiText('Enter the 6-digit code from your authenticator')
    return
  }
  tfaBusy.value = true
  try {
    await auth.apiFetch('/api/auth/2fa/confirm', {
      method: 'POST',
      body: JSON.stringify({ code: tfaCode.value }),
    })
    // Confirm bumps token_version server-side, which invalidates
    // the current session JWT. Force a re-login so the next API
    // call doesn't 401 silently.
    tfaToast.value = uiText("2FA enabled. You'll be asked for a code on your next login.")
    tfaStage.value = 'idle'
    setTimeout(() => {
      auth.clearSession()
      window.location.assign('/login')
    }, 2000)
  } catch (err) {
    tfaError.value = err.message || uiText('Could not confirm 2FA')
  } finally {
    tfaBusy.value = false
  }
}
function cancelDisable() {
  tfaCode.value = ''
  tfaPassword.value = ''
  tfaStage.value = 'idle'
  tfaError.value = ''
}
function startTfaDisable() {
  tfaStage.value = 'disable'
  tfaError.value = ''
  tfaCode.value = ''
  tfaPassword.value = ''
}
async function confirmTfaDisable() {
  tfaError.value = ''
  if (!tfaPassword.value) {
    tfaError.value = uiText('Password is required')
    return
  }
  if (!/^\d{6}$/.test(tfaCode.value) && !/^[0-9a-f]{5}-?[0-9a-f]{5}$/i.test(tfaCode.value)) {
    tfaError.value = uiText('Enter a 6-digit TOTP code or a recovery code')
    return
  }
  tfaBusy.value = true
  try {
    await auth.apiFetch('/api/auth/2fa/disable', {
      method: 'POST',
      body: JSON.stringify({
        password: tfaPassword.value,
        code: tfaCode.value,
      }),
    })
    // Disable bumps token_version too, same as confirm, so this tab's
    // session is already dead. Asking for the status again just 401'd
    // and bounced the user to /login before the toast could be read,
    // which looked like the disable had failed. Say what happened, then
    // sign out on our own terms.
    tfaToast.value = uiText('2FA disabled. Sign in again to continue.')
    tfaStage.value = 'idle'
    tfaStatus.value = { enabled: false, recovery_codes_remaining: null }
    setTimeout(() => {
      auth.clearSession()
      window.location.assign('/login')
    }, 2000)
  } catch (err) {
    tfaError.value = err.message || uiText('Could not disable 2FA')
  } finally {
    tfaBusy.value = false
  }
}
</script>

<template>
  <!-- Two-Factor Auth modal: three-stage state machine. -->
  <div class="modal-backdrop" @click.self="!required && closeTfa()" role="dialog" aria-modal="true">
    <div class="modal tfa-modal">
      <div class="modal-head">
        <div class="modal-title">{{ $msg('Two-Factor Auth') }}</div>
        <button class="btn btn-ghost btn-sm" @click="closeTfa">
          {{ required ? $msg('Sign out') : $msg('Close ✕') }}
        </button>
      </div>
      <div class="modal-body">
        <p v-if="required" class="msg">{{ $msg('Two-factor authentication is required for your role.') }}</p>
        <p v-if="tfaError && !tfaStatus" class="msg msg-error" role="alert">{{ tfaError }}</p>
        <div v-if="tfaToast" class="msg msg-success">{{ tfaToast }}</div>

        <!-- Stage: idle (status display + entry point) -->
        <template v-if="tfaStage === 'idle' && tfaStatus">
          <div v-if="tfaStatus.enabled" class="tfa-status tfa-status-on">
            <span class="tfa-badge">{{ $msg('ENABLED') }}</span>
            <p>
              {{
                $msg(
                  "Two-factor auth is on for this account. You'll be asked for a 6-digit code from your authenticator app on every login.",
                )
              }}
              <span v-if="tfaStatus.recovery_codes_remaining != null">
                <strong>{{ tfaStatus.recovery_codes_remaining }}</strong>
                {{ tfaStatus.recovery_codes_remaining === 1 ? $msg('recovery code') : $msg('recovery codes') }}
                {{ $msg('remaining.') }}
              </span>
            </p>
          </div>
          <div v-else class="tfa-status tfa-status-off">
            <span class="tfa-badge tfa-badge-off">{{ $msg('OFF') }}</span>
            <p>
              {{
                $msg(
                  'Two-factor auth adds a 6-digit code (from an authenticator app like 1Password, Authy, or Google Authenticator) on top of your password at login. We strongly recommend it for any account that runs meets.',
                )
              }}
            </p>
          </div>
          <div v-if="tfaError" class="msg msg-error">{{ tfaError }}</div>
          <div class="modal-actions">
            <button class="btn btn-ghost btn-sm" @click="closeTfa">{{ $msg('Close') }}</button>
            <button
              v-if="tfaStatus.enabled && !tfaStatus.mandatory"
              class="btn btn-primary btn-sm tfa-disable-btn"
              :disabled="tfaBusy"
              @click="startTfaDisable"
            >
              {{ $msg('Disable 2FA') }}
            </button>
            <button
              v-else-if="!tfaStatus.enabled"
              class="btn btn-primary btn-sm"
              :disabled="tfaBusy"
              @click="startTfaSetup"
            >
              {{ tfaBusy ? $msg('Starting…') : $msg('Enable 2FA') }}
            </button>
          </div>
        </template>

        <!-- Stage: setup (show QR + recovery codes, ask for code) -->
        <template v-else-if="tfaStage === 'setup' && tfaSetup">
          <p class="tfa-step">
            {{ $msg('1. Scan this QR code with your authenticator app, or paste the secret manually.') }}
          </p>
          <div class="tfa-qr">
            <img :src="tfaSetup.qr_data_url" :alt="$msg('2FA QR code')" width="200" height="200" />
            <div class="tfa-secret">
              <div class="tfa-secret-label">{{ $msg('SECRET') }}</div>
              <code class="tfa-secret-value">{{ tfaSetup.base32 }}</code>
            </div>
          </div>
          <p class="tfa-step">
            {{
              $msg(
                '2. Save these recovery codes somewhere safe. Each one is single-use and lets you sign in if you lose access to your authenticator.',
              )
            }}
            <strong>{{ $msg("You'll only see them once.") }}</strong>
          </p>
          <div class="tfa-recovery">
            <code v-for="code in tfaSetup.recovery_codes" :key="code">{{ code }}</code>
          </div>
          <p class="tfa-step">
            {{ $msg('3. Enter the current 6-digit code from your authenticator to confirm.') }}
          </p>
          <div class="field">
            <input
              class="input"
              type="text"
              inputmode="numeric"
              maxlength="6"
              placeholder="123456"
              v-model="tfaCode"
              autocomplete="one-time-code"
            />
          </div>
          <div v-if="tfaError" class="msg msg-error">{{ tfaError }}</div>
          <div class="modal-actions">
            <button class="btn btn-ghost btn-sm" @click="closeTfa">{{ $msg('Cancel') }}</button>
            <button class="btn btn-primary btn-sm" :disabled="tfaBusy" @click="confirmTfaSetup">
              {{ tfaBusy ? $msg('Confirming…') : $msg('Confirm + Enable') }}
            </button>
          </div>
        </template>

        <!-- Stage: disable (password + code re-auth) -->
        <template v-else-if="tfaStage === 'disable'">
          <p class="tfa-step">
            {{
              $msg('To turn 2FA off, confirm your password and a current authenticator code (or a recovery code).')
            }}
          </p>
          <div class="field">
            <label class="label">{{ $msg('Password') }}</label>
            <input class="input" type="password" autocomplete="current-password" v-model="tfaPassword" />
          </div>
          <div class="field">
            <label class="label">{{ $msg('6-digit code or recovery code') }}</label>
            <input
              class="input"
              type="text"
              inputmode="text"
              :placeholder="$msg('123456 or abcde-12345')"
              v-model="tfaCode"
              autocomplete="one-time-code"
            />
          </div>
          <div v-if="tfaError" class="msg msg-error">{{ tfaError }}</div>
          <div class="modal-actions">
            <button
              class="btn btn-ghost btn-sm"
              @click="cancelDisable"
            >
              {{ $msg('Back') }}
            </button>
            <button class="btn btn-primary btn-sm tfa-disable-btn" :disabled="tfaBusy" @click="confirmTfaDisable">
              {{ tfaBusy ? $msg('Disabling…') : $msg('Disable 2FA') }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped src="../views/DiverProfileView.css"></style>
