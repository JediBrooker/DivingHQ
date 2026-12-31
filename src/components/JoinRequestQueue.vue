<script setup>
// My Club loads club applications directly. My Profile and User Manager
// pass their own inbox to share the fetch with status and badge counts.
import { ref, computed, onMounted } from 'vue'
import { membershipInbox } from '@/lib/membership'
import LoadError from './LoadError.vue'
import { useAuthStore } from '@/stores/auth'
import { showError } from '@/composables/useNotify'
import EmptyState from '@/components/EmptyState.vue'

const props = defineProps({ rows: Array })
const emit = defineEmits(['decided'])

const auth = useAuthStore()
const requests = ref([])
const inbox = computed(() => membershipInbox(props.rows ?? requests.value, auth.user))
const loading = ref(!props.rows)
const failed = ref(false)
const busyId = ref(null)

async function load() {
  if (props.rows) return
  loading.value = true
  failed.value = false
  try {
    const rows = await auth.apiFetch('/api/club-change-requests')
    requests.value = rows.filter(r => r.kind === 'club_change')
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

async function decide(rq, decision) {
  busyId.value = rq.id
  try {
    await auth.apiFetch(`/api/club-change-requests/${rq.id}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    })
    requests.value = requests.value.filter(r => r.id !== rq.id)
    // A new member shows up in the co-admin picker, so let the page reload it.
    emit('decided', { request: rq, decision })
  } catch (err) {
    showError(err.message)
    if (err.code === 'already_decided') {
      if (props.rows) emit('decided', { request: rq })
      else await load()
    }
  } finally {
    busyId.value = null
  }
}

onMounted(load)
</script>

<template>
  <div v-if="loading" class="muted">…</div>
  <LoadError v-else-if="failed" @retry="load" />
  <EmptyState
    v-else-if="!rows && !inbox.length"
    icon="✓"
    :title="$t('my_club.no_join_requests_title')"
    :body="$t('my_club.no_join_requests_body')"
  />
  <h3 v-if="rows && inbox.length">{{ $msg('Membership requests') }}</h3>
  <ul v-if="inbox.length" class="rows" data-test-id="join-requests">
    <li v-for="rq in inbox" :key="rq.id" class="row card-sm">
      <div class="who">
        <span class="name">{{ rq.diver_name || rq.diver_username }}</span>
        <span class="meta">
          @{{ rq.diver_username }}
          <template v-if="rq.kind === 'org_transfer'">
            · {{ rq.initial_registration ? $msg('New registration') : $msg('Federation membership') }} · {{ rq.to_org_name }}
            <template v-if="!rq.initial_registration"> · {{ rq.from_org_name }}</template>
          </template>
          <template v-else> · {{ $t('my_club.wants_to_join', { club: rq.to_club_name }) }}</template>
          <template v-if="rq.from_club_name"> · {{ $t('my_club.currently_at', { club: rq.from_club_name }) }}</template>
        </span>
        <span v-if="rq.note" class="note">“{{ rq.note }}”</span>
      </div>
      <div class="actions">
        <button class="btn btn-ghost btn-sm" :disabled="!!busyId"
                @click="decide(rq, 'rejected')">{{ $t('my_club.reject') }}</button>
        <button class="btn btn-primary btn-sm" :disabled="!!busyId"
                @click="decide(rq, 'approved')">{{ $t('my_club.approve') }}</button>
      </div>
    </li>
  </ul>
</template>

<style scoped>
.rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-2); }
.row { display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); }
.who { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.name { font-weight: 600; color: var(--fg); }
.meta { font-size: var(--text-xs); color: var(--fg-3); }
.note { font-size: var(--text-xs); color: var(--fg-2); font-style: italic; overflow-wrap: anywhere; }
.actions { display: flex; gap: var(--space-2); flex-shrink: 0; }
.muted { color: var(--fg-3); font-size: var(--text-sm); margin: 0; }
@media (max-width: 720px) {
  .row { flex-direction: column; align-items: stretch; }
  .actions { justify-content: flex-end; }
}
</style>
