<script setup>
// What a new account sees after signing up (RegisterView) or registering
// a federation (RegisterOrgView), in place of the form.
//
// It used to be a success line and a 2.5s redirect to /login, so the
// "check your email" part was gone before anyone had read it and the
// login page then refused them with no hint why. This stays put: which
// address the link went to, a way to get another one, and the sign-in
// link for once they've clicked it. The default slot carries anything
// the caller needs to add about what happens next (a claim's vote, a
// federation waiting for review).
//
// The resend button waits 60s, starting now, because a mail was just
// sent and it can take a minute to land. The server has its own
// per-account cooldown and answers ok regardless, so this is only about
// not inviting a row of identical emails.
import { ref, onMounted, onBeforeUnmount, useId } from 'vue'
import { RouterLink } from 'vue-router'
import { useI18n } from 'vue-i18n'

const { locale } = useI18n()

const props = defineProps({
  email:    { type: String, required: true },
  username: { type: String, required: true },
})

const COOLDOWN_S = 60
const wait = ref(COOLDOWN_S)
const sending = ref(false)
const resent = ref(false)
let timer = null

// Counts down from a deadline rather than decrementing per tick: a
// background tab throttles intervals to once a minute, and the button
// shouldn't still say 40s when they come back to it.
function startCooldown() {
  const readyAt = Date.now() + COOLDOWN_S * 1000
  const tick = () => {
    wait.value = Math.max(0, Math.ceil((readyAt - Date.now()) / 1000))
    if (!wait.value) clearInterval(timer)
  }
  clearInterval(timer)
  tick()
  timer = setInterval(tick, 1000)
}

async function resend() {
  if (wait.value || sending.value) return
  sending.value = true
  try {
    await fetch('/api/auth/resend-verification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept-Language': locale.value },
      body: JSON.stringify({ username: props.username.trim() }),
    })
  } catch {
    // Same answer either way (the endpoint never says who exists), so a
    // network blip gets the same "on its way" as a real send.
  } finally {
    sending.value = false
    resent.value = true
    startCooldown()
  }
}

// The form (and the submit button that had focus) is gone once this shows,
// so focus lands on the heading and a screen reader reads where they are.
const titleEl = ref(null)
const titleId = `ci-title-${useId()}`

onMounted(() => {
  startCooldown()
  titleEl.value?.focus()
})
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <!-- Not a live region as a whole: the countdown in the button changes
       every second and would be read out every second. Only the "new link
       sent" line below is announced. -->
  <section class="check-inbox" data-testid="check-inbox" :aria-labelledby="titleId">
    <h2 :id="titleId" ref="titleEl" class="ci-title" tabindex="-1">{{ $t('auth.check_inbox.title') }}</h2>
    <p class="ci-body">
      {{ $t('auth.check_inbox.body', { email }) }}
    </p>
    <slot />
    <p class="ci-hint">{{ $t('auth.check_inbox.no_mail') }}</p>
    <button type="button" class="btn btn-ghost ci-resend" data-testid="check-inbox-resend"
            :disabled="wait > 0 || sending" @click="resend">
      {{ wait > 0 ? $t('auth.check_inbox.resend_wait', { seconds: wait }) : $t('auth.verify_email.resend_button') }}
    </button>
    <div class="ci-live" role="status">
      <p v-if="resent" class="msg msg-success ci-resent">{{ $t('auth.check_inbox.resent', { email }) }}</p>
    </div>
    <p class="ci-signin">
      {{ $t('auth.check_inbox.already') }}
      <RouterLink to="/login">{{ $t('auth.register.sign_in_link') }}</RouterLink>
    </p>
  </section>
</template>

<style scoped>
.check-inbox {
  display: flex; flex-direction: column; gap: var(--space-3);
  padding: var(--space-5);
  border: 1px solid var(--border); border-radius: var(--radius-lg);
  background: var(--surface);
}
.ci-title { margin: 0; font-size: var(--text-h3); font-weight: 600; font-style: normal; color: var(--fg); }
.ci-title:focus { outline: none; }
.ci-body { margin: 0; color: var(--fg); font-size: var(--text-sm); line-height: 1.55; overflow-wrap: anywhere; }
.ci-hint { margin: 0; color: var(--fg-3); font-size: var(--text-xs); line-height: 1.5; }
.ci-resend { align-self: flex-start; }
.ci-resent { margin: 0; }
/* Empty until a resend, and an empty flex child still costs a gap. Taken
   out of the flow rather than hidden, so the live region already exists
   when the message lands in it. */
.ci-live:empty { position: absolute; }
.ci-signin { margin: var(--space-2) 0 0; font-size: var(--text-sm); color: var(--fg-3); }
.ci-signin a { color: var(--accent); }
</style>
