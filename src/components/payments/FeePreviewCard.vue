<script setup>
import { uiText } from '../../lib/copy.js'
import { openExternal } from '@/lib/documents'
// End-user preview of an upcoming fee. Fetches the resolved fee from
// `loadUrl` (server makes it member/tier/discipline-aware) and renders
// the price with a DISABLED pay action plus a ComingSoonBanner while
// payments are dormant (payments_enabled === false). Once payments go
// live and a `checkoutUrl` is supplied, the button becomes a real "Pay"
// that hands off to Stripe. Same card gets reused across membership,
// club affiliation, fines, spectator access, owed entry charges, etc.
import { ref, computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '@/stores/auth'
import { showError } from '@/composables/useNotify'
import ComingSoonBanner from '@/components/ComingSoonBanner.vue'

const props = defineProps({
  loadUrl: { type: String, required: true },     // GET -> { fee: {price,currency,is_member,tier}|null, payments_enabled }
  checkoutUrl: { type: String, default: '' },    // POST -> { url }; only used once payments are live
  checkoutBody: { type: Object, default: () => ({}) }, // extra POST body (e.g. {kind}, {tier})
  subjectUserId: { type: String, default: '' },  // guardian paying for a dependent
  title: { type: String, default: uiText('Fee') },
  comingSoonMessage: { type: String, default: uiText('Online payments are coming soon.') },
  // When true, renders nothing if no fee's configured (keeps public pages
  // clean until a federation sets one). Default just shows a "not set" note.
  hideWhenUnset: { type: Boolean, default: false },
})

const auth = useAuthStore()
const { t } = useI18n()
const fee = ref(null)
const enabled = ref(true)
const loading = ref(true)
const busy = ref(false)

// The buyer already holds this (paid / member / active accreditation), so
// show a confirmed state instead of an actionable Pay button. The flag
// name varies by endpoint, so we just accept any of them.
const owned = computed(() => !!(fee.value && (fee.value.already_paid || fee.value.already_member || fee.value.active)))
// Memberships, club affiliations and accreditations can be bought again in
// the last 30 days before they run out (the server extends from the current
// end date). Hiding Pay for every active grant meant people could only
// renew after it lapsed, and then lost the gap.
const renewable = computed(() => owned.value && fee.value?.renewable === true)
const ownedLabel = computed(() => {
  const date = fee.value?.period_end ? String(fee.value.period_end).slice(0, 10) : ''
  if (fee.value?.already_member) return date ? t('payments.fee_card.owned_member_until', { date }) : t('payments.fee_card.owned_member')
  if (fee.value?.active) return date ? t('payments.fee_card.owned_active_until', { date }) : t('payments.fee_card.owned_active')
  return t('payments.fee_card.owned_purchased')
})

// The figure the payer actually gets charged (server-computed, includes the
// platform fee when the org passes it on to the payer). Shown whenever it
// differs from the base price so the quote matches Stripe's total exactly.
const payerTotal = computed(() => fee.value?.payer_total_cents ?? null)
const totalDiffers = computed(() =>
  payerTotal.value != null && fee.value?.price && payerTotal.value !== fee.value.price.amount_cents)

const refundNote = computed(() => {
  const rp = fee.value?.refund_policy
  if (rp === 'none') return t('payments.fee_card.refund_none')
  if (rp === 'deadline' && fee.value?.refund_deadline) return t('payments.fee_card.refund_deadline', { date: String(fee.value.refund_deadline).slice(0, 10) })
  if (rp === 'full') return t('payments.fee_card.refund_full')
  return ''
})

function money(cents, currency) {
  if (cents == null) return ''
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'GBP' }).format(cents / 100)
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency || ''}`.trim()
  }
}

async function load() {
  loading.value = true
  try {
    const sep = props.loadUrl.includes('?') ? '&' : '?'
    const loadWithSubject = props.subjectUserId
      ? `${props.loadUrl}${sep}subject_user_id=${props.subjectUserId}`
      : props.loadUrl
    const r = await auth.apiFetch(loadWithSubject)
    fee.value = r.fee
    enabled.value = r.payments_enabled !== false
  } catch (e) {
    showError(e.message || t('payments.fee_card.error_load'))
  } finally {
    loading.value = false
  }
}

async function pay() {
  if (!props.checkoutUrl || !enabled.value) return
  busy.value = true
  try {
    const body = { ...props.checkoutBody }
    if (props.subjectUserId) body.subject_user_id = props.subjectUserId
    const { url } = await auth.apiFetch(props.checkoutUrl, { method: 'POST', body: JSON.stringify(body) })
    await openExternal(url, { replace: true })
  } catch (e) {
    showError(e.message || t('payments.fee_card.error_checkout'))
    busy.value = false
  }
}

onMounted(load)
watch(() => props.subjectUserId, load)
</script>

<template>
  <div class="fee-preview">
    <p v-if="loading" class="muted">{{ t('payments.fee_card.loading') }}</p>
    <template v-else-if="fee && fee.price">
      <p class="fp-price">
        <span class="fp-title">{{ title }}:</span>
        <strong>{{ money(fee.price.amount_cents, fee.currency) }}</strong>
        <span v-if="fee.is_member" class="fp-badge">{{ t('payments.fee_card.badge_member') }}</span>
        <span v-else-if="fee.tier" class="fp-badge">{{ fee.tier }}</span>
      </p>
      <p v-if="totalDiffers" class="fp-total">{{ t('payments.fee_card.total_with_fee', { amount: money(payerTotal, fee.currency) }) }}</p>
      <p v-if="refundNote" class="fp-refund muted">{{ refundNote }}</p>
      <p v-if="owned" class="fp-owned">{{ ownedLabel }}</p>
      <template v-if="!owned || renewable">
        <button class="fp-pay" :disabled="!enabled || busy || !checkoutUrl" @click="pay">
          {{ !enabled ? t('payments.fee_card.btn_coming_soon') : (busy ? t('payments.fee_card.btn_redirecting') : (renewable ? t('payments.fee_card.btn_renew') : t('payments.fee_card.btn_pay'))) }}
        </button>
        <ComingSoonBanner v-if="!enabled" :message="comingSoonMessage" />
      </template>
    </template>
    <p v-else-if="!hideWhenUnset" class="muted">{{ t('payments.fee_card.no_fee_set', { title: title.toLowerCase() }) }}</p>
  </div>
</template>

<style scoped>
.fee-preview { display: flex; flex-direction: column; gap: .5rem; }
.fp-price { margin: 0; }
.fp-title { color: var(--muted, #777); }
.fp-badge { margin-left: .4rem; font-size: .72rem; padding: .05rem .4rem; border-radius: .4rem; background: var(--accent-soft, #eef); color: var(--accent, #3b6); text-transform: capitalize; }
.fp-pay { align-self: flex-start; padding: .5rem 1rem; border: 0; border-radius: .5rem; background: var(--accent, #3b6); color: #fff; cursor: pointer; }
.fp-pay:disabled { opacity: .6; cursor: default; }
.fp-owned { align-self: flex-start; margin: 0; color: var(--green, #2a7); font-weight: 600; }
.fp-total { margin: 0; font-size: .85rem; color: var(--fg-2, #555); }
.fp-refund { margin: 0; font-size: .8rem; }
.muted { color: var(--muted, #777); }
</style>
