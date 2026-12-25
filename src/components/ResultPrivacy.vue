<script setup>
// Loaded on demand from the member's profile or the administrator queue.
// Sensitive responses never pass through the offline cache.
import { ref, onMounted } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { confirmAction } from '@/composables/useConfirm'
import { uiText } from '@/lib/copy'
import LoadError from '@/components/LoadError.vue'

const props = defineProps({ admin: Boolean })
const auth = useAuthStore()
const rows = ref(null)
const failed = ref(false)
const busy = ref(false)
const kinds = {
  hide: () => uiText('Hide my name now'),
  access: () => uiText('Access my data'),
  correct: () => uiText('Correct my data'),
  destroy: () => uiText('Request deletion'),
}
async function load() {
  failed.value = false
  try {
    rows.value = await auth.apiFetch(props.admin ? '/api/admin/privacy' : '/api/privacy')
  } catch {
    failed.value = true
  }
}
onMounted(load)
async function change(url, body, title, method = 'POST') {
  if (busy.value || !(await confirmAction({ title }))) return
  busy.value = true
  try {
    await auth.apiFetch(url, { method, body: JSON.stringify(body) })
    await load()
  } catch {
    failed.value = true
  } finally {
    busy.value = false
  }
}
function choose(row) {
  const title = row.published
    ? uiText('Withdraw permission for this event?')
    : uiText(
        'I am the diver aged 15 or over, or have parental responsibility for this child under 15. I agree to public display of the name for this event for up to a year.',
      )
  change(
    '/api/privacy/results/' + row.event_id + '/' + row.diver_id,
    { publish: !row.published, acknowledged: true },
    title,
    'PUT',
  )
}
function request(person, kind) {
  const title =
    kind === 'hide'
      ? uiText('Hide the name on all results immediately? Contact support to restore it.')
      : uiText('Send this request for review? The privacy team will contact you.')
  change('/api/privacy/requests', { subject: person.id, kind }, title)
}
function close(item, outcome) {
  change(
    '/api/admin/privacy/' + item.id,
    { outcome, notified: true },
    uiText(
      'Confirm that you have reviewed the request and sent the decision, reasons, and complaint options to the requester.',
    ),
  )
}
</script>

<template>
  <LoadError v-if="failed" @retry="load" />
  <p v-else-if="!rows" role="status">{{ $msg('Loading…') }}</p>
  <div v-else-if="admin" class="choices">
    <h2>{{ $msg('Privacy requests') }} ({{ rows.length }})</h2>
    <article v-for="item in rows" :key="item.id" class="card choice">
      <div>
        <strong>{{ kinds[item.kind]() }} · {{ item.full_name }}</strong>
        <p>{{ item.requested_by }} · {{ item.contact }}</p>
        <p>{{ $msg('Respond by {0}', new Date(item.due_at).toLocaleDateString()) }}</p>
        <code>{{ item.subject_id }}</code>
      </div>
      <div class="actions">
        <button class="btn btn-sm btn-ghost" :disabled="busy" @click="close(item, 'declined')">
          {{ $msg('Declined') }}
        </button>
        <button class="btn btn-sm btn-primary" :disabled="busy" @click="close(item, 'completed')">
          {{ $msg('Completed') }}
        </button>
      </div>
    </article>
  </div>
  <div v-else class="choices">
    <p>
      {{
        $msg(
          'You can compete without publishing your name online. Officials still see your name. Anyone can copy public results, even if you hide your name later.',
        )
      }}
    </p>
    <section v-for="person in rows.people" :key="person.id" class="card-inset">
      <strong>{{ person.full_name }}</strong>
      <p v-if="person.results_hidden">{{ $msg('Your name is hidden. Contact support to restore it.') }}</p>
      <div
        v-for="item in rows.choices.filter((r) => r.diver_id === person.id)"
        :key="item.event_id"
        class="choice"
      >
        <div>
          {{ item.event_name }}
          <p>
            {{
              item.published
                ? $msg('Name public until {0}', new Date(item.expires_at).toLocaleDateString())
                : $msg('Event code only')
            }}
          </p>
        </div>
        <button
          v-if="item.may_publish || item.published"
          class="btn btn-sm btn-ghost"
          :disabled="busy"
          @click="choose(item)"
        >
          {{ item.published ? $msg('Withdraw') : $msg('Show name') }}
        </button>
      </div>
      <div class="actions">
        <template v-for="(label, kind) in kinds" :key="kind">
          <button
            v-if="kind !== 'hide' || !person.results_hidden"
            class="btn btn-sm btn-ghost"
            :disabled="
              busy || rows.requests.some((r) => r.subject_id === person.id && r.kind === kind && !r.resolved_at)
            "
            @click="request(person, kind)"
          >
            {{ label() }}
          </button>
        </template>
      </div>
      <p v-for="r in rows.requests.filter((q) => q.subject_id === person.id)" :key="r.submitted_at" role="status">
        {{ kinds[r.kind]() }} ·
        {{ r.resolved_at ? (r.outcome === 'completed' ? $msg('Completed') : $msg('Declined')) : $msg('Pending') }}
      </p>
    </section>
    <p>
      <RouterLink to="/privacy">{{ $msg('Privacy policy') }}</RouterLink> ·
      <a href="mailto:support@divinghq.app">support@divinghq.app</a>
    </p>
  </div>
</template>

<style scoped>
.choices {
  display: grid;
  gap: 1rem;
  min-width: 0;
  margin-block: 1rem;
  overflow-wrap: anywhere;
}
.choice,
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  align-items: center;
}
.choice {
  justify-content: space-between;
  padding-block: 0.85rem;
  border-bottom: 1px solid var(--border);
}
.actions {
  margin-block: 0.65rem;
}
p {
  color: var(--fg-2);
  line-height: 1.5;
  margin: 0.35rem 0;
}
h2 {
  font-size: 1.1rem;
}
</style>
