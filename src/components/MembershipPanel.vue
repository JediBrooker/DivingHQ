<script setup>
// Shared by My Profile and Dive Sheets. An application is separate from
// the live affiliation on /auth/me, including after a federation accepts
// and the requested club is still deciding.
import { computed, onMounted, ref } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { uiText } from '@/lib/copy'
import { showSuccess } from '@/composables/useNotify'
import LoadError from './LoadError.vue'
import JoinRequestQueue from './JoinRequestQueue.vue'
import DirectoryRequests from './DirectoryRequests.vue'
import MembershipSettings from './MembershipSettings.vue'

defineProps({ profile: Boolean })
const emit = defineEmits(['changed'])
const auth = useAuthStore()
const independent = computed(() => auth.user?.independent)
const reviews = computed(() => auth.hasRole('org_admin') || auth.isClubAdmin)
/** @type {import('vue').Ref<import('@/types').ClubChangeRequest[]>} */
const rows = ref([])
const mine = computed(() => rows.value.filter(r => r.user_id === auth.user?.id))
const pending = computed(() => mine.value.find(r => r.status === 'pending'))
const declined = computed(() => mine.value[0]?.status === 'rejected' && mine.value[0].reviewed_by !== auth.user?.id)
const needsConsent = computed(() => pending.value && !pending.value.diver_confirmed_at)
const busy = ref(false)
const loading = ref(true)
const loadError = ref('')
const error = ref('')
const waiting = ref(false)
const editing = ref(false)
const organisations = ref([])
const clubs = ref([])
const org = ref('')
const club = ref('')
const note = ref('')
const consent = ref(false)
const fetching = ref(false)
const destinationError = ref('')
const newOrg = computed(() => org.value && org.value !== auth.user?.org_id)
const transfer = computed(() => newOrg.value && !independent.value)
const leaving = computed(() => !newOrg.value && !club.value && !!auth.memberClub)
const changed = computed(() => newOrg.value || club.value !== (auth.memberClub?.id || ''))
const warning = computed(() => uiText('A transfer ends your current club membership, official roles, outstanding role requests, administrative access, and guardian links. Your past results stay with the teams you represented.'))

function destination(request) {
  if (request.kind === 'club_change') return request.to_club_name || uiText('No club')
  return [request.to_org_name, request.to_club_name].filter(Boolean).join(' · ')
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    rows.value = await auth.apiFetch('/api/club-change-requests')
  } catch (err) {
    loadError.value = err.message
  } finally {
    loading.value = false
  }
}

async function chooseOrg() {
  consent.value = false
  club.value = !newOrg.value ? auth.memberClub?.id || '' : ''
  clubs.value = []
  fetching.value = true
  destinationError.value = ''
  try {
    if (org.value) clubs.value = await auth.apiFetch(`/api/orgs/${org.value}/clubs`)
  } catch (err) {
    destinationError.value = err.message
  } finally {
    fetching.value = false
  }
}

async function open() {
  editing.value = true
  organisations.value = []
  org.value = independent.value ? '' : auth.user.org_id
  note.value = ''
  error.value = destinationError.value = ''
  fetching.value = true
  try {
    organisations.value = await auth.apiFetch('/api/orgs/active')
    await chooseOrg()
  } catch (err) {
    destinationError.value = err.message
    fetching.value = false
  }
}

async function act(action) {
  if (busy.value) return
  if (action === 'apply' && (fetching.value || destinationError.value || !org.value || !changed.value
    || (transfer.value && !consent.value))) return
  const previousOrg = auth.user.org_id
  busy.value = true
  error.value = ''
  try {
    const path = action === 'apply' ? '' : `/${pending.value.id}/${action}`
    const result = await auth.apiFetch(`/api/club-change-requests${path}`, {
      method: 'POST',
      body: action === 'apply' ? JSON.stringify({
        to_org_id: org.value, to_club_id: club.value || null, note: leaving.value ? null : note.value.trim() || null,
      }) : undefined,
    })
    editing.value = false
    await Promise.all([load(), auth.fetchMe()])
    if (result.finalised) emit('changed', previousOrg !== auth.user?.org_id)
    showSuccess(action === 'cancel' ? uiText('Request cancelled')
      : result.finalised ? uiText('Membership updated') : uiText('Request sent'))
  } catch (err) {
    error.value = err.message
    if (err.code === 'already_decided') {
      await Promise.all([load(), auth.fetchMe()])
      emit('changed', previousOrg !== auth.user?.org_id)
    }
  } finally {
    busy.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="card membership" data-testid="membership">
    <div class="line">
      <div>
        <h2>{{ $msg('Membership') }}</h2>
        <strong v-if="independent">{{ $msg('Independent') }}</strong>
        <span v-else data-test-id="my-club-current">
          {{ auth.memberClub?.name || $msg('No club set') }}
          <template v-if="auth.memberClub?.status === 'pending'">{{ $msg('· awaiting approval') }}</template>
        </span>
      </div>
      <button v-if="!loading && !loadError && !waiting && !pending && !editing && !auth.user?.is_system_admin"
              class="btn btn-ghost btn-sm" :disabled="busy" @click="open">
        {{ independent ? $msg('Join a federation') : profile ? $msg('Change club or federation') : $msg('Request club change') }}
      </button>
    </div>
    <p v-if="independent">
      {{ $msg('Join a federation before entering its events or joining its clubs.') }}
      <RouterLink v-if="profile && auth.hasRole('diver')" to="/competitor">{{ $msg('Prepare a personal dive list') }}</RouterLink>
    </p>
    <LoadError v-if="loadError" :message="loadError" @retry="load" />
    <template v-else-if="pending">
      <strong>{{ $msg('Pending') }} · {{ destination(pending) }}</strong>
      <p v-if="needsConsent">{{ pending.kind === 'org_transfer' && !independent ? warning
        : $msg('A request may be accepted immediately. Your membership stays the same while you wait. The federation and club decide separately.') }}</p>
      <p v-else-if="pending.kind === 'org_transfer'">
        {{ $msg('Waiting for the receiving federation. It decides first, then any club request goes to the club.') }}
      </p>
      <p v-else>{{ $msg('Waiting for the new club. Your membership stays as it is until the club accepts.') }}</p>
      <div class="line">
        <button v-if="needsConsent" class="btn btn-primary btn-sm" :disabled="busy" @click="act('confirm')">{{ pending.kind === 'org_transfer' ? $msg('Confirm transfer') : $msg('Confirm') }}</button>
        <button class="btn btn-ghost btn-sm" :disabled="busy" @click="act('cancel')">{{ $msg('Cancel request') }}</button>
      </div>
    </template>
    <form v-else-if="editing" class="stack" @submit.prevent="act('apply')">
      <div class="choices">
        <label>{{ $msg('Destination federation') }}
          <select class="select" v-model="org" :disabled="busy || fetching" required @change="chooseOrg">
            <option value="" disabled>{{ $msg('Choose a federation') }}</option>
            <option v-for="o in organisations" :key="o.id" :value="o.id">{{ o.name }} · {{ o.country_code }}</option>
          </select>
        </label>
        <label>{{ $msg('Destination club') }}
          <select class="select" v-model="club" :disabled="busy || fetching || !org">
            <option value="">{{ $msg('No club') }}</option>
            <option v-for="c in clubs" :key="c.id" :value="c.id">{{ c.name }} {{ c.short_code }}</option>
          </select>
        </label>
      </div>
      <LoadError v-if="destinationError" :message="destinationError" @retry="organisations.length ? chooseOrg() : open()" />
      <p v-if="leaving">{{ $msg('You will leave your current club immediately.') }}</p>
      <template v-else>
        <p>{{ $msg('A request may be accepted immediately. Your membership stays the same while you wait. The federation and club decide separately.') }}</p>
        <label>{{ $msg('Note (optional)') }}
          <input class="input" v-model="note" maxlength="500" :disabled="busy">
        </label>
      </template>
      <template v-if="transfer">
        <p>{{ warning }}</p>
        <label><input type="checkbox" v-model="consent" :disabled="busy" required> {{ $msg('I consent to this federation transfer.') }}</label>
      </template>
      <div class="line">
        <button type="button" class="btn btn-ghost btn-sm" :disabled="busy || fetching" @click="editing = false; error = ''">{{ $msg('Cancel') }}</button>
        <button class="btn btn-primary btn-sm" :disabled="busy || fetching || !!destinationError || !org || !changed || (transfer && !consent)">
          {{ leaving ? $msg('Leave club') : $msg('Submit request') }}
        </button>
      </div>
    </form>
    <p v-else-if="declined">{{ $msg('Request declined') }} · {{ destination(mine[0]) }}</p>
    <p v-if="error" class="msg msg-error" role="alert">{{ error }}</p>
    <DirectoryRequests v-if="profile" :key="auth.memberClub?.id || auth.user.org_id" :warning="warning"
      :pending="!!pending || editing" @waiting="waiting = $event" />
    <RouterLink v-else-if="editing" to="/profile">{{ $msg("Can't find your club or federation?") }}</RouterLink>
    <template v-if="profile && reviews">
      <JoinRequestQueue v-if="!loadError" :rows="rows" @decided="load" />
      <MembershipSettings />
    </template>
  </section>
</template>

<style scoped>
.membership, .stack { display: grid; gap: var(--space-3); min-width: 0; grid-template-columns: minmax(0, 1fr); }
.membership { margin-block-end: var(--space-4); overflow-wrap: anywhere; }
.line { display: flex; gap: var(--space-2); justify-content: space-between; align-items: center; flex-wrap: wrap; }
h2 { font-size: var(--text-h2); margin: 0; }
p { margin: 0; color: var(--fg-2); font-size: var(--text-sm); }
.choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: var(--space-3); }
label { font-size: var(--text-sm); min-width: 0; }
.select, .input { margin-top: var(--space-1); width: 100%; }
</style>
