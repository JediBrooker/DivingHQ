<script setup>
import { computed, onMounted, ref } from 'vue'
import { useCountryOptions } from '@/composables/useCountryOptions'
import { useAuthStore } from '@/stores/auth'
import { uiText } from '@/lib/copy'
import { showSuccess } from '@/composables/useNotify'
import LoadError from './LoadError.vue'

defineProps({ warning: String, pending: Boolean })
const emit = defineEmits(['waiting'])
const auth = useAuthStore()
const { countryOptions } = useCountryOptions()
/** @type {import('vue').Ref<import('@/types').DirectoryInbox>} */
const inbox = ref({ mine: [], review: [], claimable: null })
const waiting = computed(() => inbox.value.mine.some(r => r.status === 'pending' && r.kind !== 'club_claim'))
const kind = ref('')
const name = ref('')
const country = ref('')
const org = ref('')
const region = ref('')
const organisations = ref([])
const regions = ref([])
const note = ref('')
const consent = ref(false)
const matches = ref({})
const choices = ref({})
const busy = ref(false)
const error = ref('')
const loadError = ref('')
const transfer = computed(() => !auth.user.independent && (kind.value === 'federation' || org.value !== auth.user.org_id))

function title(type) {
  if (type === 'club_claim') return uiText('Club claim')
  return type === 'club' ? uiText('Missing club') : uiText('Missing federation')
}

async function load() {
  loadError.value = ''
  try {
    inbox.value = await auth.apiFetch('/api/directory-requests')
    emit('waiting', waiting.value)
  } catch (err) {
    loadError.value = err.message
  }
}

async function chooseOrg() {
  consent.value = false
  region.value = ''
  regions.value = []
  if (!org.value) return
  busy.value = true
  error.value = ''
  try {
    const data = await auth.apiFetch(`/api/orgs/${org.value}/regions`)
    regions.value = data.regions
  } catch (err) {
    error.value = err.message
    org.value = ''
  } finally {
    busy.value = false
  }
}

async function open(type) {
  kind.value = type
  error.value = note.value = name.value = country.value = ''
  consent.value = false
  if (type !== 'club') return
  org.value = auth.user.independent ? '' : auth.user.org_id
  busy.value = true
  try {
    organisations.value = await auth.apiFetch('/api/orgs/active')
    await chooseOrg()
  } catch (err) {
    kind.value = ''
    error.value = err.message
  } finally {
    busy.value = false
  }
}

async function showClubs(request) {
  if (choices.value[request.id]) return
  busy.value = true
  try {
    const clubs = await auth.apiFetch(`/api/orgs/${request.org_id}/clubs`)
    choices.value[request.id] = clubs.filter(c => c.region_id === request.region_id)
    matches.value[request.id] = ''
  } catch (err) {
    error.value = err.message
  } finally {
    busy.value = false
  }
}

async function send(decision, id) {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    const body = id ? { decision, match_id: decision === 'approve' ? matches.value[id] || null : null } : kind.value === 'club_claim'
      ? { kind: kind.value, club_id: inbox.value.claimable.id, note: note.value }
      : { kind: kind.value, name: name.value, note: note.value, consent: consent.value,
        ...(kind.value === 'club' ? { org_id: org.value, region_id: region.value || null } : { country_code: country.value }) }
    await auth.apiFetch('/api/directory-requests' + (id ? `/${id}/decision` : ''), {
      method: 'POST', body: JSON.stringify(body),
    })
    kind.value = ''
    if (!id) showSuccess(uiText('Request sent'))
  } catch (err) {
    error.value = err.message
  } finally {
    await load()
    busy.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="directory" data-testid="directory">
    <LoadError v-if="loadError" :message="loadError" @retry="load" />
    <template v-else-if="!auth.user.is_system_admin">
      <details v-if="!pending && !waiting && !kind">
        <summary>{{ $msg("Can't find your club or federation?") }}</summary>
        <div class="buttons">
          <button v-for="type in ['club','federation']" :key="type" class="btn btn-ghost btn-sm" :disabled="busy" @click="open(type)">
            {{ title(type) }}
          </button>
        </div>
      </details>
      <button v-if="inbox.claimable && !kind" class="btn btn-ghost btn-sm" :disabled="busy" @click="open('club_claim')">
        {{ $msg('Claim this club') }} · {{ inbox.claimable.name }}
      </button>
      <form v-if="kind" @submit.prevent="send()">
        <strong>{{ title(kind) }}</strong>
        <template v-if="kind === 'club'">
          <label>{{ $msg('Destination federation') }}
            <select v-model="org" class="select" required :disabled="busy" @change="chooseOrg">
              <option value="" disabled>{{ $msg('Choose a federation') }}</option>
              <option v-for="o in organisations" :key="o.id" :value="o.id">{{ o.name }} · {{ o.country_code }}</option>
            </select>
          </label>
          <label v-if="regions.length">{{ $t('claims.kind_region') }}
            <select v-model="region" class="select" required :disabled="busy" @change="consent = false">
              <option value="" disabled>—</option>
              <option v-for="r in regions" :key="r.id" :value="r.id">{{ r.name }}</option>
            </select>
          </label>
        </template>
        <label v-if="kind === 'federation'">{{ $t('profile.field_country') }}
          <select v-model="country" class="select" required :disabled="busy" @change="consent = false">
            <option value="" disabled>—</option>
            <option v-for="c in countryOptions" :key="c.code" :value="c.code">{{ c.name }}</option>
          </select>
        </label>
        <label v-if="kind !== 'club_claim'">{{ kind === 'club' ? $msg('Club name') : $msg('Federation') }}
          <input v-model.trim="name" class="input" maxlength="255" required :disabled="busy" @input="consent = false">
        </label>
        <strong v-else>{{ inbox.claimable?.name }}</strong>
        <label>{{ kind === 'club_claim' ? $msg('Explain your role and how it can be verified.') : $msg('Note (optional)') }}
          <textarea v-model.trim="note" class="input" maxlength="1500" :required="kind === 'club_claim'" :disabled="busy" />
        </label>
        <template v-if="kind !== 'club_claim'">
          <p v-if="transfer">{{ warning }}</p>
          <label><input type="checkbox" v-model="consent" required :disabled="busy">
            {{ $msg('If approved, apply to join this destination. This does not give you administrative access.') }}
            <template v-if="transfer">{{ $msg('I consent to this federation transfer.') }}</template>
          </label>
        </template>
        <div class="buttons">
          <button type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="kind = ''; error = ''">{{ $msg('Cancel') }}</button>
          <button class="btn btn-primary btn-sm" :disabled="busy || (kind === 'club_claim' ? !note || !inbox.claimable : !consent || !name)">
            {{ $msg('Submit request') }}
          </button>
        </div>
      </form>
    </template>
    <p v-if="error" class="msg msg-error" role="alert">{{ error }}</p>
    <template v-for="group in ['mine','review']" :key="group">
      <strong v-if="inbox[group].length">{{ group === 'mine' ? $t('request_role.your_requests') : $msg('Review') }}</strong>
      <article v-for="r in inbox[group]" :key="r.id">
        <strong>{{ title(r.kind) }} · {{ r.name }}</strong>
        <p>{{ [r.region_name, r.org_name, r.country_code].filter(Boolean).join(' · ') }}</p>
        <p v-if="r.club_name && r.club_name !== r.name">{{ $msg('Destination club') }} · {{ r.club_name }}</p>
        <p v-if="group === 'review'">{{ r.full_name }}</p>
        <p v-if="r.note">{{ r.note }}</p>
        <span v-if="r.status === 'pending'">{{ $msg('Pending') }}</span>
        <span v-else-if="r.status === 'cancelled'">{{ $msg('Cancelled') }}</span>
        <span v-else-if="r.status === 'approved'">{{ $t('claims.status_approved') }}</span>
        <span v-else-if="r.status === 'rejected'">{{ $t('claims.status_rejected') }}</span>
        <span v-else-if="r.status === 'revoked'">{{ $t('claims.status_revoked') }}</span>
        <div v-if="group === 'review'" class="buttons">
          <template v-if="r.status === 'pending'">
            <template v-if="r.kind === 'club'">
              <button v-if="!choices[r.id]" class="btn btn-ghost btn-sm" :disabled="busy" @click="showClubs(r)">
                {{ $msg('Destination club') }} · {{ $msg('Review') }}
              </button>
              <label v-else>{{ $msg('Destination club') }}
                <select class="select" v-model="matches[r.id]" :disabled="busy">
                  <option value="">{{ $msg('Create a new club') }} · {{ r.name }}</option>
                  <option v-for="c in choices[r.id]" :key="c.id" :value="c.id">{{ c.name }} {{ c.short_code }}</option>
                </select>
              </label>
            </template>
            <strong v-if="r.kind === 'club_claim'">{{ $msg('Check the request before granting club administration.') }}</strong>
            <button class="btn btn-primary btn-sm" :disabled="busy" @click="send('approve', r.id)">{{ $t('claims.approve') }}<template v-if="r.kind === 'club' && !matches[r.id]"> · {{ r.name }}</template></button>
            <button class="btn btn-ghost btn-sm" :disabled="busy" @click="send('reject', r.id)">{{ $t('claims.reject') }}</button>
          </template>
          <button v-else class="btn btn-ghost btn-sm" :disabled="busy" @click="send('revoke', r.id)">{{ $t('claims.revoke') }}</button>
        </div>
        <button v-else-if="r.status === 'pending'" class="btn btn-ghost btn-sm" :disabled="busy" @click="send('cancel', r.id)">
          {{ $msg('Cancel request') }}
        </button>
      </article>
    </template>
  </div>
</template>

<style scoped>
.directory, form, article { display: grid; gap: var(--space-2); min-width: 0; font-size: var(--text-sm); }
.directory:empty { display: none; }
.buttons { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-2); }
summary { cursor: pointer; }
label, article { min-width: 0; }
.select, .input { width: 100%; margin-top: var(--space-1); }
p { margin: 0; color: var(--fg-2); }
</style>
