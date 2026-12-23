<script setup>
import { uiText } from '../lib/copy.js'
import { ref, computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { isValidPassword } from '@/lib/passwordPolicy'
import { showSuccess } from '@/composables/useNotify'
import { useBodyScrollLock } from '@/composables/useBodyScrollLock'
import { useWidgetDashboard } from '@/composables/useWidgetDashboard'

// Migration 053 surfaces: self-delete + reunite-on-return.
import DeleteAccountDialog   from '@/components/DeleteAccountDialog.vue'
import ClaimCandidatesModal  from '@/components/ClaimCandidatesModal.vue'
import RequestRoleDialog     from '@/components/RequestRoleDialog.vue'
// Preferences (own profile): appearance + language, per the redesign.
import ThemeToggle from '@/components/ThemeToggle.vue'
import LocaleSwitcher from '@/components/LocaleSwitcher.vue'
import { Palette, Languages, CalendarDays } from '@lucide/vue'

// Per-widget components, see src/components/profile-widgets/.
// Each takes a `data` prop (the relevant analytics / profile
// slice) and renders its own .card block. Two of them also need
// auxiliary props: RecentFormWidget wants targetId for the
// score-sheet link, and ComparePeersWidget wants the org name
// for its header. `widgetProps()` below routes those through.
import ScoreTrendWidget       from '@/components/profile-widgets/ScoreTrendWidget.vue'
import PersonalBestsWidget    from '@/components/profile-widgets/PersonalBestsWidget.vue'
import RecentFormWidget       from '@/components/profile-widgets/RecentFormWidget.vue'
import PlacingsWidget         from '@/components/profile-widgets/PlacingsWidget.vue'
import HeightBreakdownWidget  from '@/components/profile-widgets/HeightBreakdownWidget.vue'
import RoundStaminaWidget     from '@/components/profile-widgets/RoundStaminaWidget.vue'
import QualityMixWidget       from '@/components/profile-widgets/QualityMixWidget.vue'
import DdRiskWidget           from '@/components/profile-widgets/DdRiskWidget.vue'
import FrequentDivesWidget    from '@/components/profile-widgets/FrequentDivesWidget.vue'
import StreakWidget           from '@/components/profile-widgets/StreakWidget.vue'
import ComparePeersWidget     from '@/components/profile-widgets/ComparePeersWidget.vue'
import EventTypeSplitsWidget  from '@/components/profile-widgets/EventTypeSplitsWidget.vue'
import YearOverYearWidget     from '@/components/profile-widgets/YearOverYearWidget.vue'

const route = useRoute()
const auth = useAuthStore()
const { t } = useI18n()

const profile = ref(null)
const loading = ref(false)
const error = ref('')
// True while we're rendering a stale (cached) copy and waiting
// for the network refresh to land. Surfaces as a small banner
// on the page so the diver knows the data is being verified.
const fromCache = ref(false)

// Analytics payload, populated alongside the profile via a
// seperate /analytics call so the heavy aggregations don't block
// the main profile render.
const analytics = ref(null)
const analyticsLoading = ref(false)

// Self-serve dashboard. The diver picks which widgets to show on
// their profile; the choices persist via PUT /api/users/me/dashboard.
// Catalog is the source of truth for labels + descriptions; the
// backend validates against the same set of IDs.
const WIDGET_CATALOG = [
  { id: 'score_trend',       get label() { return uiText('Score Trend') },           get desc() { return uiText('Total scores across meets over time, as a line chart.') } },
  { id: 'personal_bests',    get label() { return uiText('Personal Bests') },        get desc() { return uiText('Best dive total per (code + position + height).') } },
  { id: 'recent_form',       get label() { return uiText('Recent Form') },           get desc() { return uiText('Last 5 meets with finishing position and total.') } },
  { id: 'placings',          get label() { return uiText('Medal Counts') },          get desc() { return uiText('Lifetime tally of gold / silver / bronze + finalist appearances.') } },
  { id: 'height_breakdown',  get label() { return uiText('Height Breakdown') },      get desc() { return uiText('Average and best dive total per board height.') } },
  { id: 'round_stamina',     get label() { return uiText('Round-by-Round Form') },   get desc() { return uiText('Average score by round number — do you fade in later rounds?') } },
  { id: 'quality_mix',       get label() { return uiText('Score Quality Mix') },     get desc() { return uiText('Distribution of judge scores across the World Aquatics categories.') } },
  { id: 'dd_risk',           get label() { return uiText('DD Risk Profile') },       get desc() { return uiText('Average + max DD attempted; how you score at the upper bound.') } },
  { id: 'frequent_dives',    get label() { return uiText('Go-To Dives') },           get desc() { return uiText('Top 5 most-attempted dives with avg / best totals.') } },
  { id: 'streak',            get label() { return uiText('Current Streak') },        get desc() { return uiText('Consecutive top-3 / top-1 finishes from your most recent meet.') } },
  { id: 'compare_peers',     get label() { return uiText('Compare to Peers') },      get desc() { return uiText('Your average DD and dive scores vs. the rest of your organisation.') } },
  { id: 'event_type_splits', get label() { return uiText('Synchro vs Individual') }, get desc() { return uiText('Per-event-type split: meets, dive count, average + best totals.') } },
  { id: 'year_over_year',    get label() { return uiText('Year-over-Year') },        get desc() { return uiText('Calendar-year deltas: meets, average, best, podiums per year.') } },
]
// :id route param is optional, falls back to the logged-in user.
const targetId = computed(() => route.params.id || auth.user?.id)
const isSelf = computed(() => targetId.value && targetId.value === auth.user?.id)

// Competition details (own profile): date of birth and gender, the two
// fields entry eligibility reads (lib/entry-eligibility.js). Saved through
// PUT /api/users/me/details and mirrored into the session user so the
// dashboard prompt and Dive Sheets pick the change up without a reload.
const detailsDob = ref('')
const detailsGender = ref('')
const detailsSaving = ref(false)
const detailsMsg = ref('')
const detailsErr = ref('')
const detailsToday = new Date().toISOString().slice(0, 10)
const detailsMissing = computed(() => isSelf.value && !!auth.user && (!auth.user.date_of_birth || !auth.user.gender))
const detailsDirty = computed(() =>
  (detailsDob.value || '') !== (auth.user?.date_of_birth || '')
  || (detailsGender.value || '') !== (auth.user?.gender || ''),
)
watch(() => auth.user, (u) => {
  detailsDob.value = u?.date_of_birth || ''
  detailsGender.value = u?.gender || ''
}, { immediate: true })
async function saveDetails() {
  detailsMsg.value = ''
  detailsErr.value = ''
  detailsSaving.value = true
  try {
    const saved = await auth.apiFetch('/api/users/me/details', {
      method: 'PUT',
      body: JSON.stringify({ date_of_birth: detailsDob.value || '', gender: detailsGender.value || '' }),
    })
    auth.saveSession({ ...auth.user, date_of_birth: saved.date_of_birth, gender: saved.gender })
    detailsMsg.value = t('profile.details.saved')
    setTimeout(() => { detailsMsg.value = '' }, 4000)
  } catch (err) {
    detailsErr.value = err?.message || t('profile.details.failed')
  } finally {
    detailsSaving.value = false
  }
}

// Widget toggles + order (Customise modal), the date-range filter and
// the print button, shared with the judge analysis page. Choices persist
// via PUT /api/users/me/dashboard, which validates against the same ids.
const {
  customizing, customizeSaving, customizeErr, dragIndex, dragOverIndex, fromDate, toDate,
  orderedEnabled, isEnabled, widgetOrder, customizeList, toggleWidget,
  onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd,
  dateQS, applyDateFilter, clearDateFilter, exportPDF,
} = useWidgetDashboard({
  auth,
  catalog: WIDGET_CATALOG,
  defaults: ['score_trend', 'personal_bests', 'recent_form', 'placings'],
  saveUrl: '/api/users/me/dashboard',
  profile,
  isSelf,
  reload: () => load(),
})

// Inline club edit state
const editing = ref(false)
const clubs = ref([])
const clubChoice = ref('')           // selected club_id or ''
const savingClub = ref(false)
const saveError = ref('')
const clubRequestSent = ref(false)    // a join / switch went off as a request
// Asking for a role after signup (RequestRoleDialog).
const requestRoleOpen = ref(false)

// Password change state
const pwEditing  = ref(false)
const pwCurrent  = ref('')
const pwNew      = ref('')
const pwConfirm  = ref('')
const pwSaving   = ref(false)
const pwError    = ref('')
const pwSuccess  = ref(false)

function openPasswordEditor() {
  pwEditing.value = true
  pwCurrent.value = ''
  pwNew.value = ''
  pwConfirm.value = ''
  pwError.value = ''
  pwSuccess.value = false
}

// =============================================================
// Email change: Migration 044.
//
// Two-step flow: user confirms password + types a new email, we
// POST to /api/users/me/email/change-request, server mails a
// verification link to the NEW address. Clicking the link lands
// the user on /confirm-email-change (separate view), which posts
// the token to /api/auth/confirm-email-change and swaps the
// email server-side. Confirming bumps token_version so every
// session is forced through re-login.
// =============================================================
const emEditing  = ref(false)
const emNew      = ref('')
const emPassword = ref('')
const emSaving   = ref(false)
const emError    = ref('')
const emSuccess  = ref('')

function openEmailEditor() {
  emEditing.value = true
  emNew.value = ''
  emPassword.value = ''
  emError.value = ''
  emSuccess.value = ''
}
function closeEmailEditor() {
  emEditing.value = false
  emError.value = ''
}
async function saveEmail() {
  emError.value = ''
  emSuccess.value = ''
  const v = (emNew.value || '').trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
    emError.value = uiText('Enter a valid email address')
    return
  }
  if (!emPassword.value) {
    emError.value = uiText('Current password is required to change your email')
    return
  }
  emSaving.value = true
  try {
    const body = await auth.apiFetch('/api/users/me/email/change-request', {
      method: 'POST',
      body: JSON.stringify({
        new_email: v,
        current_password: emPassword.value,
      }),
    })
    emSuccess.value = body?.message
      || uiText('Check your new email inbox for a confirmation link. It expires in 30 minutes.')
    emPassword.value = ''
  } catch (err) {
    emError.value = err.message || uiText('Email change request failed')
  } finally {
    emSaving.value = false
  }
}

// =============================================================
// 2FA: Two-Factor Auth setup / disable. Backed by:
//   GET  /api/auth/2fa/status   { enabled, recovery_codes_remaining }
//   POST /api/auth/2fa/setup    → { base32, otpauth_url, qr_data_url, recovery_codes[] }
//   POST /api/auth/2fa/confirm  { code } → enables
//   POST /api/auth/2fa/disable  { password, code } → disables
//
// The flow is a small state machine:
//   stage = 'idle'    panel shows enabled/disabled status
//   stage = 'setup'   we have a fresh secret + QR; user enters code
//   stage = 'disable' user must provide password + a current code
// =============================================================
const tfaOpen   = ref(false)
// Lock background scroll for every modal on this profile screen.
// DeleteAccountDialog + ClaimCandidatesModal lock themselves via
// their own useBodyScrollLock calls, the composable's reference
// counter means double-locking is safe.
useBodyScrollLock().lockWhile(computed(() =>
  customizing.value || editing.value ||
  pwEditing.value || emEditing.value || tfaOpen.value ||
  requestRoleOpen.value
))
const tfaStage  = ref('idle')               // idle | setup | disable
const tfaStatus = ref(null)                  // { enabled, recovery_codes_remaining }
const tfaSetup  = ref(null)                  // { base32, qr_data_url, recovery_codes[] }
const tfaCode   = ref('')                    // 6-digit input
const tfaPassword = ref('')                  // for disable flow
const tfaError  = ref('')
const tfaBusy   = ref(false)
const tfaToast  = ref('')                    // success message

async function openTfa() {
  tfaOpen.value = true
  tfaStage.value = 'idle'
  tfaError.value = ''
  tfaCode.value = ''
  tfaPassword.value = ''
  tfaSetup.value = null
  tfaToast.value = ''
  await refreshTfaStatus()
}
function closeTfa() {
  tfaOpen.value = false
  tfaStage.value = 'idle'
  tfaError.value = ''
  // Drop the secret if the user closed mid-setup, no big deal,
  // they'll get a fresh one on the next attempt.
  tfaSetup.value = null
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
    tfaToast.value = uiText('2FA enabled. You\'ll be asked for a code on your next login.')
    tfaStage.value = 'idle'
    setTimeout(() => { auth.clearSession(); window.location.assign('/login') }, 2000)
  } catch (err) {
    tfaError.value = err.message || uiText('Could not confirm 2FA')
  } finally {
    tfaBusy.value = false
  }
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
        code:     tfaCode.value,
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
    setTimeout(() => { auth.clearSession(); window.location.assign('/login') }, 2000)
  } catch (err) {
    tfaError.value = err.message || uiText('Could not disable 2FA')
  } finally {
    tfaBusy.value = false
  }
}
function closePasswordEditor() {
  pwEditing.value = false
  pwError.value = ''
}
async function savePassword() {
  pwError.value = ''
  if (!isValidPassword(pwNew.value)) {
    pwError.value = t('auth.reset.min_length_error')
    return
  }
  if (pwNew.value !== pwConfirm.value) {
    pwError.value = uiText('New passwords don\'t match')
    return
  }
  pwSaving.value = true
  try {
    const data = await auth.apiFetch('/api/users/me/password', {
      method: 'PUT',
      body: JSON.stringify({
        current_password: pwCurrent.value,
        new_password:     pwNew.value,
      }),
    })
    if (data?.token) auth.saveSession(data)
    pwSuccess.value = true
    setTimeout(() => { pwEditing.value = false; pwSuccess.value = false }, 1200)
  } catch (err) {
    pwError.value = err.message || uiText('Password change failed')
  } finally {
    pwSaving.value = false
  }
}

async function load() {
  if (!targetId.value) return
  // Analytics goes out alongside the profile rather than after it: it's
  // a separate endpoint so the heavy aggregations don't hold up the
  // headline stats, and waiting for the profile first only cost a round
  // trip. Cached too, so a return visit feels instant.
  loadAnalytics()
  const url = `/api/divers/${targetId.value}/profile${dateQS()}`
  loading.value = true
  error.value = ''
  fromCache.value = false
  try {
    // Stale-while-revalidate via IndexedDB. If we have a cached
    // copy from a previous load it shows instantly; the network
    // call updates it underneath. Critical for diver phones on
    // poolside wifi: the app stays usable when the network
    // momentarily drops.
    const result = await auth.cachedApiFetch(url, {
      cache: {
        onUpdate(fresh) {
          profile.value = fresh
          fromCache.value = false
        },
      },
    })
    if (result.data) {
      profile.value = result.data
      fromCache.value = result.fromCache
    } else if (!profile.value) {
      error.value = uiText('Offline and no cached profile yet')
    }
  } catch (err) {
    error.value = err.message
  } finally {
    loading.value = false
  }
}

async function loadAnalytics() {
  if (!targetId.value) return
  analyticsLoading.value = true
  try {
    const result = await auth.cachedApiFetch(`/api/divers/${targetId.value}/analytics${dateQS()}`, {
      cache: { onUpdate(fresh) { analytics.value = fresh } },
    })
    if (result.data) analytics.value = result.data
  } finally {
    analyticsLoading.value = false
  }
}

async function openClubEditor() {
  saveError.value = ''
  clubRequestSent.value = false
  editing.value = true
  clubChoice.value = profile.value?.diver?.club_id ?? ''
  // Lazy-load clubs only when the editor opens
  try {
    const orgId = profile.value?.diver?.org_id
    if (!orgId) { clubs.value = []; return }
    const body = await auth.apiFetch(`/api/orgs/${orgId}/clubs`)
    clubs.value = Array.isArray(body) ? body : []
  } catch {
    clubs.value = []
  }
}

function closeClubEditor() {
  editing.value = false
  saveError.value = ''
}

// Leaving a club is yours to do. Joining or switching one needs whoever
// runs it to say yes (the federation, or where there's none yet the
// club's own admins), so that files a club change request instead of
// trying the direct PUT, which would only answer 403. An org admin (or
// the sysadmin) is the one who'd approve it anyway, so they still set
// their own club in one go.
async function saveClub() {
  savingClub.value = true
  saveError.value = ''
  clubRequestSent.value = false
  const current = profile.value?.diver?.club_id || ''
  const setsDirectly = auth.hasRole('org_admin')
  try {
    if (clubChoice.value && clubChoice.value !== current && !setsDirectly) {
      await auth.apiFetch('/api/club-change-requests', {
        method: 'POST',
        body: JSON.stringify({ to_club_id: clubChoice.value }),
      })
      clubRequestSent.value = true
      return
    }
    if (clubChoice.value === current) {
      editing.value = false
      return
    }
    await auth.apiFetch(`/api/users/${targetId.value}/club`, {
      method: 'PUT',
      body: JSON.stringify({ club_id: clubChoice.value || null }),
    })
    // Reflect new club in the local profile so the header updates
    if (clubChoice.value) {
      const c = clubs.value.find(c => c.id === clubChoice.value)
      profile.value.diver.club_id   = clubChoice.value
      profile.value.diver.club_name = c?.name ?? null
      profile.value.diver.club_code = c?.short_code ?? null
    } else {
      profile.value.diver.club_id   = null
      profile.value.diver.club_name = null
      profile.value.diver.club_code = null
    }
    editing.value = false
  } catch (err) {
    saveError.value = err.message
  } finally {
    savingClub.value = false
  }
}

// =========================================================
// Widget registry: maps each dashboard widget id to its Vue
// component, plus how to look up the data slice + extra props
// each component needs. The v-for in the template renders one
// `<component :is>` per enabled id; this object is the routing
// layer so the template doesn't carry per-widget branches.
// =========================================================
const widgets = {
  score_trend:       ScoreTrendWidget,
  personal_bests:    PersonalBestsWidget,
  recent_form:       RecentFormWidget,
  placings:          PlacingsWidget,
  height_breakdown:  HeightBreakdownWidget,
  round_stamina:     RoundStaminaWidget,
  quality_mix:       QualityMixWidget,
  dd_risk:           DdRiskWidget,
  frequent_dives:    FrequentDivesWidget,
  streak:            StreakWidget,
  compare_peers:     ComparePeersWidget,
  event_type_splits: EventTypeSplitsWidget,
  year_over_year:    YearOverYearWidget,
}
// score_trend + personal_bests are baked into the /profile
// response (heavy aggregates that already live on the row).
// Everything else comes from /analytics, which loads in parallel.
function widgetData(id) {
  if (id === 'score_trend')    return profile.value?.score_trend
  if (id === 'personal_bests') return profile.value?.personal_bests
  return analytics.value?.[id]
}
function widgetExtraProps(id) {
  if (id === 'recent_form') {
    return { targetId: targetId.value, loading: analyticsLoading.value }
  }
  if (id === 'compare_peers') {
    return { orgName: profile.value?.diver?.org_name || '' }
  }
  return {}
}

onMounted(load)
watch(targetId, load)

// --------------------------------------------------------------
// Account deletion + claim-past-results (Migration 053)
//
// Both flows live behind buttons in the danger zone at the
// bottom of the page. Self-only: public visitors and other
// org members never see them.
// --------------------------------------------------------------
const router = useRouter()
const deleteOpen = ref(false)
const claimOpen = ref(false)
const claimEmpty = ref(false)
const claimChecking = ref(false)

function openDeleteDialog() {
  deleteOpen.value = true
}

async function onAccountDeleted() {
  // Clear in-process auth + storage. The server already
  // invalidated the JWT (token_version bump) so any in-flight
  // request would 401 anyway, but explicit local cleanup means
  // the next view doesn't try to render stale "me" data.
  deleteOpen.value = false
  auth.clearSession()
  showSuccess(t('profile.delete.confirmation_toast'), { timeoutMs: 10000 })
  router.push('/')
}

// Manual "Find past competition entries" entry point. Kicks
// off a claim-candidates fetch, and if the server returns >0
// candidates we surface the modal; if zero, show a fleeting
// "nothing found" notice instead so the user at least knows
// the button did something.
async function openClaimDialog() {
  if (!isSelf.value) return
  claimChecking.value = true
  claimEmpty.value = false
  try {
    const data = await auth.apiFetch('/api/users/me/claim-candidates', {
      method: 'POST',
    })
    const list = Array.isArray(data?.candidates) ? data.candidates : []
    if (list.length === 0) {
      claimEmpty.value = true
      setTimeout(() => { claimEmpty.value = false }, 4000)
      return
    }
    claimOpen.value = true
  } catch (err) {
    // Surface server errors as a transient warning; the danger
    // zone isn't a primary path so we don't take over the page.
    claimEmpty.value = false
    showSuccess(err?.message || uiText('Failed to look up past entries'))
  } finally {
    claimChecking.value = false
  }
}

function onClaimed() {
  claimOpen.value = false
  showSuccess(t('profile.claim.success_toast'))
  // Re-fetch the profile so the freshly-linked dives appear
  // in the widgets without a hard reload.
  load()
}
</script>

<template>
  <div class="profile-wrap">
    <div class="page-header">
      <div>
        <div class="page-label">{{ $msg('Diver Profile') }}</div>
        <h1 class="page-title">{{ profile?.diver?.full_name || $msg('Loading…') }}</h1>
        <div v-if="profile?.diver" class="page-sub">
          {{ profile.diver.org_name }}
          <span v-if="profile.diver.country_code"> · {{ profile.diver.country_code }}</span>
          <span v-if="profile.diver.club_name" class="page-sub-club">
            · {{ profile.diver.club_name }}<span v-if="profile.diver.club_code" class="club-code">{{ profile.diver.club_code }}</span>
          </span>
        </div>
      </div>
      <div class="header-actions">
        <button v-if="profile && isSelf" class="btn btn-ghost btn-sm" @click="customizing = true">
          {{ $msg('⚙ Customize') }}
        </button>
        <button v-if="profile" class="btn btn-ghost btn-sm" @click="exportPDF" v-tip="$msg('Open print dialog — choose \'Save as PDF\' to export.')">
          {{ $msg('📄 Export PDF') }}
        </button>
        <button v-if="profile && isSelf" class="btn btn-ghost btn-sm" @click="openClubEditor">
          {{ $msg('Change Club') }}
        </button>
        <button v-if="profile && isSelf" class="btn btn-ghost btn-sm" data-test-id="request-role-button"
                @click="requestRoleOpen = true">
          {{ $t('request_role.button') }}
        </button>
        <button v-if="profile && isSelf" class="btn btn-ghost btn-sm" @click="openEmailEditor">
          {{ $msg('Change Email') }}
        </button>
        <button v-if="profile && isSelf" class="btn btn-ghost btn-sm" @click="openPasswordEditor">
          {{ $msg('Change Password') }}
        </button>
        <button v-if="profile && isSelf" class="btn btn-ghost btn-sm" @click="openTfa">
          {{ $msg('🔐 Two-Factor Auth') }}
        </button>
        <!-- Public visitors land here from a scoreboard diver-link
             with no session. Send them somewhere useful instead of
             a Dashboard link they can't enter. -->
        <RouterLink v-if="auth.isLoggedIn" to="/dashboard" class="btn btn-ghost btn-sm">{{ $msg('← Dashboard') }}</RouterLink>
        <RouterLink v-else to="/scoreboard" class="btn btn-ghost btn-sm">{{ $msg('← Scoreboard') }}</RouterLink>
        <RouterLink v-if="!auth.isLoggedIn" to="/login" class="btn btn-primary btn-sm">{{ $msg('Sign in') }}</RouterLink>
      </div>
    </div>

    <!-- Date-range filter strip. Applies to every aggregate widget;
         empty fields = no filter on that side. The Apply button
         deliberately requires a click so partial input doesn't fire
         a request mid-edit. -->
    <div v-if="profile" class="filter-strip no-print">
      <span class="filter-label">{{ $msg('Date range') }}</span>
      <input type="date" class="filter-input" v-model="fromDate" :max="toDate || undefined" :aria-label="$msg('From date')">
      <span class="filter-sep">→</span>
      <input type="date" class="filter-input" v-model="toDate" :min="fromDate || undefined" :aria-label="$msg('To date')">
      <button class="btn btn-primary btn-sm" @click="applyDateFilter" :disabled="loading">
        {{ $msg('Apply') }}
      </button>
      <button v-if="fromDate || toDate" class="btn btn-ghost btn-sm" @click="clearDateFilter">
        {{ $msg('Clear') }}
      </button>
      <span v-if="fromDate || toDate" class="filter-active">
        {{ $msg('Showing') }} {{ fromDate || '…' }} → {{ toDate || $msg('today') }}
      </span>
    </div>

    <div v-if="loading && !profile" class="empty">{{ $msg('Loading profile…') }}</div>
    <div v-else-if="fromCache" class="cache-banner">
      <span class="cache-dot"></span>
      {{ $msg('Showing your last saved copy — refreshing in the background') }}
    </div>
    <div v-else-if="error" class="msg msg-error">{{ error }}</div>
    <div v-else-if="profile" class="content">
      <!-- Headline stats: always pinned to the top via order: -1 -->
      <div class="stats-row" :style="{ order: -1 }">
        <div class="stat">
          <div class="stat-num">{{ profile.stats.total_meets || 0 }}</div>
          <div class="stat-label">{{ $msg('Meets Entered') }}</div>
        </div>
        <div class="stat">
          <div class="stat-num">{{ profile.stats.total_dives || 0 }}</div>
          <div class="stat-label">{{ $msg('Dives Performed') }}</div>
        </div>
        <div class="stat">
          <div class="stat-num">
            {{ profile.stats.avg_dd != null ? Number(profile.stats.avg_dd).toFixed(2) : '—' }}
          </div>
          <div class="stat-label">{{ $msg('Avg DD Attempted') }}</div>
        </div>
        <div class="stat">
          <div class="stat-num">
            {{ profile.stats.best_single_dive != null ? Number(profile.stats.best_single_dive).toFixed(1) : '—' }}
          </div>
          <div class="stat-label">{{ $msg('Best Single Dive') }}</div>
        </div>
      </div>

      <!-- Dashboard widgets: one component per id, in saved
           order. The wrapper carries the CSS `order` so drag-
           reorder still works without forcing every widget root
           to re-declare `:style`. Empty wrappers (e.g. StreakWidget
           with no active streak) get hidden via `.widget-slot:empty`. -->
      <div
        v-for="id in orderedEnabled"
        :key="id"
        class="widget-slot"
        :style="{ order: widgetOrder(id) }"
      >
        <component
          :is="widgets[id]"
          :data="widgetData(id)"
          v-bind="widgetExtraProps(id)"
        />
      </div>
    </div>

    <!-- Danger zone: self-delete + claim-past-results entry
         points. Self-only; never rendered for visitors viewing
         someone else's profile. Pinned to the bottom via a high
         CSS order so account-management actions stay below the
         analytics widgets even when widgets get reordered. -->
    <!-- Competition details (own profile only). Entry eligibility
         checks the event's gender and age group against these; a
         diver with either missing can't enter a men's, women's or
         age-group event and the dashboard sends them here. -->
    <section v-if="isSelf" class="pref-section" :style="{ order: 8900 }" data-test-id="competition-details">
      <h2 class="pref-title">{{ $t('profile.details.title') }}</h2>
      <div class="pref-card">
        <div class="set-row details-row">
          <div class="set-row-info">
            <div class="set-ic"><CalendarDays /></div>
            <div>
              <div class="set-title">{{ $t('profile.details.title') }}</div>
              <div class="set-desc">{{ $t('profile.details.body') }}</div>
              <div v-if="detailsMissing" class="set-desc details-missing">{{ $t('profile.details.missing') }}</div>
            </div>
          </div>
          <form class="set-control details-form" @submit.prevent="saveDetails">
            <label class="details-field">
              <span class="label">{{ $t('profile.details.date_of_birth') }}</span>
              <input class="input" type="date" v-model="detailsDob" :max="detailsToday" min="1900-01-01"
                     autocomplete="bday" data-test-id="details-dob">
            </label>
            <label class="details-field">
              <span class="label">{{ $t('profile.details.gender') }}</span>
              <select class="select" v-model="detailsGender" data-test-id="details-gender">
                <option value="">{{ $t('genders.placeholder') }}</option>
                <option value="female">{{ $t('genders.female') }}</option>
                <option value="male">{{ $t('genders.male') }}</option>
                <option value="other">{{ $t('genders.other') }}</option>
                <option value="prefer_not_to_say">{{ $t('genders.prefer_not_to_say') }}</option>
              </select>
            </label>
            <button type="submit" class="btn btn-primary btn-sm" :disabled="detailsSaving || !detailsDirty" data-test-id="details-save">
              {{ detailsSaving ? '…' : $t('profile.details.save') }}
            </button>
            <span v-if="detailsMsg" class="details-msg ok" role="status">{{ detailsMsg }}</span>
            <span v-if="detailsErr" class="details-msg err" role="alert">{{ detailsErr }}</span>
          </form>
        </div>
      </div>
    </section>

    <!-- Preferences (own profile only): appearance + language.
         Surfaced here per the redesign; both controls persist
         globally (theme via the ui store, locale via vue-i18n). -->
    <section v-if="isSelf" class="pref-section" :style="{ order: 9000 }">
      <h2 class="pref-title">{{ $msg('Preferences') }}</h2>
      <div class="pref-card">
        <div class="set-row">
          <div class="set-row-info">
            <div class="set-ic"><Palette /></div>
            <div>
              <div class="set-title">{{ $msg('Appearance') }}</div>
              <div class="set-desc">{{ $msg('Choose a light or dark theme. Applies across DivingHQ on this device.') }}</div>
            </div>
          </div>
          <div class="set-control"><ThemeToggle /></div>
        </div>
        <div class="set-row">
          <div class="set-row-info">
            <div class="set-ic"><Languages /></div>
            <div>
              <div class="set-title">{{ $msg('Language') }}</div>
              <div class="set-desc">{{ $msg('Pick the language for the interface. Your choice is remembered on this device.') }}</div>
            </div>
          </div>
          <div class="set-control"><LocaleSwitcher /></div>
        </div>
      </div>
    </section>

    <section
      v-if="profile && isSelf"
      class="danger-zone"
      :style="{ order: 9999 }"
      data-test-id="profile-danger-zone"
    >
      <h2 class="danger-title">{{ $t('profile.section_danger') }}</h2>
      <div class="danger-row">
        <div class="danger-text">
          <div class="danger-row-title">{{ $t('profile.claim.title') }}</div>
          <p class="danger-body">
            <span v-if="claimEmpty">{{ $t('profile.claim.find_none') }}</span>
          </p>
        </div>
        <button
          class="btn btn-ghost btn-sm"
          :disabled="claimChecking"
          @click="openClaimDialog"
          data-test-id="claim-find-button"
        >
          {{ claimChecking ? '…' : $t('profile.claim.find_button') }}
        </button>
      </div>
      <div class="danger-row danger-row-destructive">
        <div class="danger-text">
          <div class="danger-row-title">{{ $t('profile.delete.title') }}</div>
          <p class="danger-body">{{ $t('profile.delete.body') }}</p>
        </div>
        <button
          class="btn btn-danger btn-sm"
          @click="openDeleteDialog"
          data-test-id="delete-account-button"
        >
          {{ $t('profile.delete.action') }}
        </button>
      </div>
    </section>
  </div>

  <DeleteAccountDialog
    v-if="deleteOpen"
    @close="deleteOpen = false"
    @deleted="onAccountDeleted"
  />

  <RequestRoleDialog
    v-if="requestRoleOpen"
    :has-club="!!profile?.diver?.club_id"
    @close="requestRoleOpen = false"
  />

  <ClaimCandidatesModal
    v-if="claimOpen"
    variant="manual"
    @close="claimOpen = false"
    @skipped="claimOpen = false"
    @claimed="onClaimed"
  />

  <!-- Customize Dashboard modal: toggle on/off + drag-to-reorder.
       Order is taken from `customizeList`: enabled widgets first
       (in saved order), then disabled widgets. Dragging a row
       commits a new order through PUT /api/users/me/dashboard. -->
  <div v-if="customizing" class="modal-backdrop" @click.self="customizing = false">
    <div class="modal customize-modal">
      <div class="modal-head">
        <div class="modal-title">{{ $msg('Customize Dashboard') }}</div>
        <button class="btn btn-ghost btn-sm" @click="customizing = false">{{ $msg('Done') }}</button>
      </div>
      <div class="modal-body">
        <p class="modal-hint" style="margin-top:0">
          {{ $msg('Toggle widgets on or off. Drag the ⋮⋮ handle to re-order. Changes save automatically.') }}
        </p>
        <div class="widget-toggles" @dragend="onDragEnd">
          <div
            v-for="(w, idx) in customizeList"
            :key="w.id"
            :class="['widget-toggle',
                     { 'is-dragging': dragIndex === idx,
                       'is-drop-target': dragOverIndex === idx && dragIndex !== idx,
                       'is-disabled': !isEnabled(w.id) }]"
            :draggable="isSelf"
            @dragstart="onDragStart(idx, $event)"
            @dragover="onDragOver(idx, $event)"
            @dragleave="onDragLeave(idx)"
            @drop="onDrop(idx, $event)"
          >
            <span class="drag-handle" v-tip="isSelf ? $msg('Drag to re-order') : ''">⋮⋮</span>
            <input type="checkbox"
                   :checked="isEnabled(w.id)"
                   :disabled="customizeSaving || !isSelf"
                   @change="toggleWidget(w.id)">
            <div class="widget-toggle-text">
              <div class="widget-toggle-label">{{ w.label }}</div>
              <div class="widget-toggle-desc">{{ w.desc }}</div>
            </div>
          </div>
        </div>
        <div v-if="customizeErr" class="msg msg-error">{{ customizeErr }}</div>
      </div>
    </div>
  </div>

  <!-- Club edit modal -->
  <div v-if="editing" class="modal-backdrop" @click.self="closeClubEditor">
    <div class="modal">
      <div class="modal-head">
        <div class="modal-title">{{ $msg('Change Club') }}</div>
        <button class="btn btn-ghost btn-sm" @click="closeClubEditor">{{ $msg('Close ✕') }}</button>
      </div>
      <div class="modal-body">
        <div class="field">
          <label class="label">{{ $msg('Club (') }}{{ profile?.diver?.org_name || $msg('your organisation') }})</label>
          <select class="select" v-model="clubChoice">
            <option value="">{{ $msg('— No club / independent —') }}</option>
            <option v-for="c in clubs" :key="c.id" :value="c.id">
              {{ c.name }}<template v-if="c.short_code"> ({{ c.short_code }})</template>
            </option>
          </select>
          <p v-if="!clubs.length" class="modal-hint">
            {{ $msg('No clubs are registered for your organisation yet. Ask your org admin to create one, or') }} <RouterLink to="/users">{{ $msg('manage clubs from the User Manager') }}</RouterLink> {{ $msg('if you have access.') }}
          </p>
        </div>
        <div v-if="saveError" class="msg msg-error">{{ saveError }}</div>
        <div v-if="clubRequestSent" class="msg msg-success" data-test-id="club-request-sent">
          {{ $t('profile.club_request_sent') }}
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost btn-sm" @click="closeClubEditor">{{ $msg('Cancel') }}</button>
          <button v-if="!clubRequestSent" class="btn btn-primary btn-sm" :disabled="savingClub" @click="saveClub">
            {{ savingClub ? $msg('Saving…') : $msg('Save') }}
          </button>
        </div>
      </div>
    </div>
  </div>

  <!-- Password change modal -->
  <div v-if="pwEditing" class="modal-backdrop" @click.self="closePasswordEditor">
    <div class="modal">
      <div class="modal-head">
        <div class="modal-title">{{ $msg('Change Password') }}</div>
        <button class="btn btn-ghost btn-sm" @click="closePasswordEditor">{{ $msg('Close ✕') }}</button>
      </div>
      <div class="modal-body">
        <div v-if="pwSuccess" class="msg msg-success">{{ $msg('Password updated') }}</div>
        <template v-else>
          <div class="field">
            <label class="label">{{ $msg('Current password') }}</label>
            <input class="input" type="password" autocomplete="current-password" v-model="pwCurrent">
          </div>
          <div class="field">
            <label class="label">{{ $msg('New password') }}</label>
            <input class="input" type="password" autocomplete="new-password" v-model="pwNew">
            <p class="modal-hint">{{ $t('auth.reset.min_length_error') }}</p>
          </div>
          <div class="field">
            <label class="label">{{ $msg('Confirm new password') }}</label>
            <input class="input" type="password" autocomplete="new-password" v-model="pwConfirm">
          </div>
          <div v-if="pwError" class="msg msg-error">{{ pwError }}</div>
          <div class="modal-actions">
            <button class="btn btn-ghost btn-sm" @click="closePasswordEditor">{{ $msg('Cancel') }}</button>
            <button class="btn btn-primary btn-sm" :disabled="pwSaving" @click="savePassword">
              {{ pwSaving ? $msg('Saving…') : $msg('Save Password') }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>

  <!-- Email change modal: Migration 044. -->
  <div v-if="emEditing" class="modal-backdrop" @click.self="closeEmailEditor">
    <div class="modal">
      <div class="modal-head">
        <div class="modal-title">{{ $msg('Change Email') }}</div>
        <button class="btn btn-ghost btn-sm" @click="closeEmailEditor">{{ $msg('Close ✕') }}</button>
      </div>
      <div class="modal-body">
        <div v-if="emSuccess" class="msg msg-success">{{ emSuccess }}</div>
        <template v-else>
          <p class="modal-hint">
            {{ $msg('We\'ll send a confirmation link to the new address — your email won\'t change until you click it. The link expires in 30 minutes. Once confirmed you\'ll be signed out of every device for safety.') }}
          </p>
          <div class="field">
            <label class="label">{{ $msg('New email address') }}</label>
            <input
              class="input"
              type="email"
              autocomplete="email"
              placeholder="you@example.com"
              v-model="emNew"
            >
          </div>
          <div class="field">
            <label class="label">{{ $msg('Current password') }}</label>
            <input
              class="input"
              type="password"
              autocomplete="current-password"
              v-model="emPassword"
            >
          </div>
          <div v-if="emError" class="msg msg-error">{{ emError }}</div>
          <div class="modal-actions">
            <button class="btn btn-ghost btn-sm" @click="closeEmailEditor">{{ $msg('Cancel') }}</button>
            <button class="btn btn-primary btn-sm" :disabled="emSaving" @click="saveEmail">
              {{ emSaving ? $msg('Sending…') : $msg('Send confirmation link') }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>

  <!-- Two-Factor Auth modal: three-stage state machine. -->
  <div v-if="tfaOpen" class="modal-backdrop" @click.self="closeTfa">
    <div class="modal tfa-modal">
      <div class="modal-head">
        <div class="modal-title">{{ $msg('Two-Factor Auth') }}</div>
        <button class="btn btn-ghost btn-sm" @click="closeTfa">{{ $msg('Close ✕') }}</button>
      </div>
      <div class="modal-body">
      <div v-if="tfaToast" class="msg msg-success">{{ tfaToast }}</div>

      <!-- Stage: idle (status display + entry point) -->
      <template v-if="tfaStage === 'idle' && tfaStatus">
        <div v-if="tfaStatus.enabled" class="tfa-status tfa-status-on">
          <span class="tfa-badge">{{ $msg('ENABLED') }}</span>
          <p>
            {{ $msg('Two-factor auth is on for this account. You\'ll be asked for a 6-digit code from your authenticator app on every login.') }}
            <span v-if="tfaStatus.recovery_codes_remaining != null">
              <strong>{{ tfaStatus.recovery_codes_remaining }}</strong>
              {{ tfaStatus.recovery_codes_remaining === 1 ? $msg('recovery code') : $msg('recovery codes') }} {{ $msg('remaining.') }}
            </span>
          </p>
        </div>
        <div v-else class="tfa-status tfa-status-off">
          <span class="tfa-badge tfa-badge-off">{{ $msg('OFF') }}</span>
          <p>
            {{ $msg('Two-factor auth adds a 6-digit code (from an authenticator app like 1Password, Authy, or Google Authenticator) on top of your password at login. We strongly recommend it for any account that runs meets.') }}
          </p>
        </div>
        <div v-if="tfaError" class="msg msg-error">{{ tfaError }}</div>
        <div class="modal-actions">
          <button class="btn btn-ghost btn-sm" @click="closeTfa">{{ $msg('Close') }}</button>
          <button v-if="tfaStatus.enabled"
                  class="btn btn-primary btn-sm tfa-disable-btn"
                  :disabled="tfaBusy"
                  @click="startTfaDisable">{{ $msg('Disable 2FA') }}</button>
          <button v-else
                  class="btn btn-primary btn-sm"
                  :disabled="tfaBusy"
                  @click="startTfaSetup">{{ tfaBusy ? $msg('Starting…') : $msg('Enable 2FA') }}</button>
        </div>
      </template>

      <!-- Stage: setup (show QR + recovery codes, ask for code) -->
      <template v-else-if="tfaStage === 'setup' && tfaSetup">
        <p class="tfa-step">
          {{ $msg('1. Scan this QR code with your authenticator app, or paste the secret manually.') }}
        </p>
        <div class="tfa-qr">
          <img :src="tfaSetup.qr_data_url" :alt="$msg('2FA QR code')" width="200" height="200">
          <div class="tfa-secret">
            <div class="tfa-secret-label">{{ $msg('SECRET') }}</div>
            <code class="tfa-secret-value">{{ tfaSetup.base32 }}</code>
          </div>
        </div>
        <p class="tfa-step">
          {{ $msg('2. Save these recovery codes somewhere safe. Each one is single-use and lets you sign in if you lose access to your authenticator.') }} <strong>{{ $msg('You\'ll only see them once.') }}</strong>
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
          >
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
          {{ $msg('To turn 2FA off, confirm your password and a current authenticator code (or a recovery code).') }}
        </p>
        <div class="field">
          <label class="label">{{ $msg('Password') }}</label>
          <input class="input" type="password" autocomplete="current-password" v-model="tfaPassword">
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
          >
        </div>
        <div v-if="tfaError" class="msg msg-error">{{ tfaError }}</div>
        <div class="modal-actions">
          <button class="btn btn-ghost btn-sm" @click="tfaStage = 'idle'; tfaError = ''">{{ $msg('Back') }}</button>
          <button class="btn btn-primary btn-sm tfa-disable-btn" :disabled="tfaBusy" @click="confirmTfaDisable">
            {{ tfaBusy ? $msg('Disabling…') : $msg('Disable 2FA') }}
          </button>
        </div>
      </template>
      </div>
    </div>
  </div>
</template>

<style scoped src="./DiverProfileView.css"></style>
