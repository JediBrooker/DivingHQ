<script setup>
// Only the destination's own seats are editable. Pick one at a time so
// a multi-club admin can see exactly which policy they are changing.
import { computed, ref, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { uiText } from '@/lib/copy'
import { showSuccess, showError } from '@/composables/useNotify'
import LoadError from './LoadError.vue'

const auth = useAuthStore()
const path = '/api/membership/settings'
const options = ref([])
const selected = ref('')
const current = computed(() => options.value.find(o => o.id === selected.value))
const draft = ref({})
const busy = ref(false)
const error = ref('')

async function load() {
  busy.value = true
  error.value = ''
  try {
    /** @type {import('@/types').MembershipSettings} */
    const { organisations, clubs } = await auth.apiFetch(path)
    options.value = [
      ...organisations.map(o => ({ ...o, federation: true })),
      ...clubs,
    ]
    selected.value = options.value[0]?.id
  } catch (err) {
    error.value = err.message
  } finally {
    busy.value = false
  }
}
watch(current, row => { draft.value = { ...row } })

async function save() {
  const row = draft.value
  const settings = row.federation ? {
    org_id: row.id,
    auto_approve_registrations: row.auto_approve_registrations,
    auto_approve_transfers: row.auto_approve_transfers,
  } : { club_id: row.id, auto_approve_members: row.auto_approve_members }
  busy.value = true
  try {
    await auth.apiFetch(path, { method: 'PUT', body: JSON.stringify(settings) })
    Object.assign(current.value, row)
    showSuccess(uiText('Membership settings saved'))
  } catch (err) {
    showError(err.message)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <details @toggle="!options.length && $event.target.open && load()">
    <summary>{{ $msg('Membership settings') }}</summary>
    <LoadError v-if="error" :message="error" @retry="load" />
    <form v-else-if="current" @submit.prevent="save">
      <select class="select" v-model="selected" :aria-label="$msg('Federation or club')" :disabled="busy">
        <option v-for="row in options" :key="row.id" :value="row.id">
          {{ row.federation ? $msg('Federation') : $msg('Club') }} · {{ row.name }}
        </option>
      </select>
      <p>{{ $msg('Untick to review future requests. Existing requests stay open. If there are no active administrators, membership is automatic.') }}</p>
      <template v-if="current.federation">
        <label><input type="checkbox" v-model="draft.auto_approve_registrations" :disabled="busy"> {{ $msg('Automatically accept new registrations') }}</label>
        <label><input type="checkbox" v-model="draft.auto_approve_transfers" :disabled="busy"> {{ $msg('Automatically accept incoming transfers') }}</label>
      </template>
      <label v-else><input type="checkbox" v-model="draft.auto_approve_members" :disabled="busy"> {{ $msg('Automatically accept new club members') }}</label>
      <button class="btn btn-primary btn-sm" :disabled="busy">{{ $msg('Save settings') }}</button>
    </form>
    <p v-else>{{ busy ? $msg('Loading…') : $msg('No membership settings available') }}</p>
  </details>
</template>

<style scoped>
details { font-size: var(--text-sm); }
summary { cursor: pointer; font-weight: 600; }
form { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-3); margin-top: var(--space-3); }
p { color: var(--fg-2); margin: 0; }
.select { max-width: 100%; }
</style>
