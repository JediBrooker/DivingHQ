<script setup>
import { uiText } from '../../lib/copy.js'
import { saveRemoteDocument } from '@/lib/documents'
/* MeetReadinessModal shows the per-meet readiness report
 * (blockers, hard conflicts, late-arrival / synchro pendings,
 * per-federation splits). Extracted from ManagerView.vue, opened
 * from a meet section's "Readiness" button. Read-only apart from
 * the CSV export.
 *
 * Mount contract: the parent mounts this with v-if keyed on the
 * target meet, so every open re-fetches the report (same as the
 * old openMeetReadinessReport()). The body scroll lock stays in
 * the parent, keyed off the same open condition.
 *
 * State boundary: report / loading / csv-busy / error are OWNED
 * here. Nothing in the parent needs patching afterwards, so the
 * only emit is `close`.
 */
import { ref } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { showSuccess, showError } from '@/composables/useNotify'
import BaseModal from '@/components/BaseModal.vue'
import ModalHeader from '@/components/control/ModalHeader.vue'

const props = defineProps({
  meet: { type: Object, required: true },
})
defineEmits(['close'])

const auth = useAuthStore()

const readinessReport = ref(null)
const readinessLoading = ref(false)
const readinessCsvBusy = ref(false)
const readinessErr = ref('')

async function loadReadinessReport() {
  readinessLoading.value = true
  try {
    readinessReport.value = await auth.apiFetch(`/api/meets/${props.meet.id}/readiness-report`)
  } catch (err) {
    readinessErr.value = err.message || uiText('Failed to load readiness report')
  } finally {
    readinessLoading.value = false
  }
}
// Initial load on mount; same cadence as the old open handler.
loadReadinessReport()

async function downloadMeetReadinessCsv() {
  readinessCsvBusy.value = true
  try {
    const saved = await saveRemoteDocument(`/api/meets/${props.meet.id}/readiness-report?format=csv`, `meet-readiness-${props.meet.id}.csv`)
    if (saved) showSuccess(uiText('Readiness CSV downloaded'))
  } catch (err) {
    showError(err.message || uiText('Failed to download readiness CSV'))
  } finally {
    readinessCsvBusy.value = false
  }
}
</script>

<template>
  <BaseModal max-width="860px" @close="$emit('close')">
    <template #default="{ titleId }">
      <ModalHeader :title-id="titleId" :title="$msg('Meet Readiness')" :subtitle="meet?.name" @close="$emit('close')">
        <button class="btn btn-ghost btn-sm"
                :disabled="readinessCsvBusy || !readinessReport"
                @click="downloadMeetReadinessCsv">
          {{ readinessCsvBusy ? $msg('Exporting…') : $msg('Export CSV') }}
        </button>
      </ModalHeader>
      <div class="lb-body">
        <div v-if="readinessErr" class="msg msg-error">{{ readinessErr }}</div>
        <div v-if="readinessLoading" class="hint">{{ $msg('Loading readiness report…') }}</div>

        <template v-if="readinessReport && !readinessLoading">
      <div class="readiness-summary">
        <div class="readiness-stat">
          <span>{{ readinessReport.summary.ready_count }}/{{ readinessReport.summary.event_count }}</span>
          <strong>{{ $msg('ready') }}</strong>
        </div>
        <div class="readiness-stat">
          <span>{{ readinessReport.summary.blocker_count }}</span>
          <strong>{{ $msg('blockers') }}</strong>
        </div>
        <div class="readiness-stat">
          <span>{{ readinessReport.summary.hard_conflict_count }}</span>
          <strong>{{ $msg('hard conflicts') }}</strong>
        </div>
        <div class="readiness-stat">
          <span>{{ readinessReport.summary.late_arrival_pending_count }}</span>
          <strong>{{ $msg('late reviews') }}</strong>
        </div>
        <div class="readiness-stat">
          <span>{{ readinessReport.summary.synchro_pending_count }}</span>
          <strong>{{ $msg('synchro pending') }}</strong>
        </div>
      </div>

      <div v-if="readinessReport.summary.soft_conflict_count" class="hint readiness-note">
        {{ readinessReport.summary.soft_conflict_count }} {{ readinessReport.summary.soft_conflict_count === 1 ? $msg('soft schedule warning') : $msg('soft schedule warnings') }} {{ $msg('also detected.') }}
      </div>

      <div v-if="!readinessReport.events.length" class="enrolled-empty">
        {{ $msg('This meet has no events yet.') }}
      </div>
      <ul v-else class="readiness-event-list">
        <li v-for="event in readinessReport.events" :key="event.event_id"
            :class="['readiness-event-row', event.ready ? 'ready' : 'blocked']">
          <div class="readiness-event-main">
            <div>
              <div class="readiness-event-name">{{ event.event_name }}</div>
              <div class="readiness-event-meta">
                {{ event.active_diver_count }} {{ $msg('active ·') }}
                {{ event.judge_count }}/{{ event.required_judges }} {{ $msg('judges ·') }}
                {{ event.federations.length || 1 }} {{ (event.federations.length || 1) === 1 ? $msg('federation') : $msg('federations') }}
              </div>
            </div>
            <span :class="['readiness-state-chip', event.ready ? 'ok' : 'warn']">
              {{ event.ready ? $msg('Ready') : (event.blockers.length === 1 ? $msg('{0} blocker', event.blockers.length) : $msg('{0} blockers', event.blockers.length)) }}
            </span>
          </div>

          <div v-if="event.blockers.length" class="readiness-blockers">
            <span v-for="blocker in event.blockers" :key="blocker.key" class="readiness-blocker">
              {{ blocker.label }}
            </span>
          </div>

          <div v-if="event.late_arrival_pending_count || event.synchro_pending_count" class="readiness-blockers secondary">
            <span v-if="event.late_arrival_pending_count" class="readiness-blocker">
              {{ event.late_arrival_pending_count }} {{ event.late_arrival_pending_count === 1 ? $msg('late arrival') : $msg('late arrivals') }}
            </span>
            <span v-if="event.synchro_pending_count" class="readiness-blocker">
              {{ event.synchro_pending_count }} {{ event.synchro_pending_count === 1 ? $msg('synchro partner') : $msg('synchro partners') }} {{ $msg('missing') }}
            </span>
          </div>

          <div v-if="event.federations.length > 1" class="readiness-feds">
            <span v-for="fed in event.federations" :key="fed.org_id" class="readiness-fed">
              {{ fed.country_code || fed.org_name }}
              <strong>{{ fed.active_diver_count }}</strong>
              <em v-if="fed.incomplete_diver_count">{{ fed.incomplete_diver_count }} {{ $msg('incomplete') }}</em>
            </span>
          </div>
        </li>
      </ul>
        </template>
      </div>
    </template>
  </BaseModal>
</template>

<style scoped>
/* Readiness styles moved here from ManagerView.css (the .readiness-*
   rules are exclusive to this modal). .enrolled-empty and .hint are
   copies of the ManagerView.css ones, shared with the teams /
   federations modals and the rest of the manager page. The header
   rules went when BaseModal + ModalHeader took over the frame. */

.readiness-summary {
  display: grid; grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 0.55rem; margin: 0.85rem 0 1rem;
}
.readiness-stat {
  min-width: 0; padding: 0.65rem 0.75rem;
  border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--bg-3);
}
.readiness-stat span {
  display: block; font-family: var(--font-display); font-size: 18px;
  font-weight: 800; color: var(--text);
}
.readiness-stat strong {
  display: block; margin-top: 0.15rem;
  font-family: var(--font-display); font-size: 9px; font-weight: 700;
  letter-spacing: 0.16em; text-transform: uppercase; color: var(--text-3);
}
.readiness-note {
  padding: 0.55rem 0.75rem; border-inline-start: 3px solid var(--amber);
  background: rgba(245, 158, 11, 0.08); border-radius: 4px;
}
.readiness-event-list {
  list-style: none; padding: 0; margin: 0.85rem 0 0;
  display: flex; flex-direction: column; gap: 0.55rem;
}
.readiness-event-row {
  border: 1px solid var(--border); border-radius: var(--radius-sm);
  padding: 0.75rem; background: var(--surface);
}
.readiness-event-row.ready { border-color: rgba(16, 185, 129, 0.35); }
.readiness-event-row.blocked { border-color: rgba(245, 158, 11, 0.35); }
.readiness-event-main {
  display: flex; align-items: flex-start; justify-content: space-between;
  gap: 0.8rem;
}
.readiness-event-name {
  font-family: var(--font-display); font-size: 14px; font-weight: 800;
  color: var(--text);
}
.readiness-event-meta {
  margin-top: 0.2rem; font-family: var(--font-mono); font-size: 11px;
  color: var(--text-3);
}
.readiness-state-chip {
  flex-shrink: 0; padding: 0.2rem 0.45rem; border-radius: 999px;
  font-family: var(--font-display); font-size: 9px; font-weight: 800;
  letter-spacing: 0.12em; text-transform: uppercase;
}
.readiness-state-chip.ok {
  color: var(--green); background: rgba(16, 185, 129, 0.12);
}
.readiness-state-chip.warn {
  color: var(--amber); background: rgba(245, 158, 11, 0.12);
}
.readiness-blockers,
.readiness-feds {
  display: flex; flex-wrap: wrap; gap: 0.35rem;
  margin-top: 0.55rem;
}
.readiness-blockers.secondary { opacity: 0.9; }
.readiness-blocker,
.readiness-fed {
  display: inline-flex; align-items: center; gap: 0.35rem;
  padding: 0.22rem 0.45rem; border: 1px solid var(--border);
  border-radius: 999px; background: var(--bg-3);
  font-family: var(--font-mono); font-size: 10.5px; color: var(--text-2);
}
.readiness-fed strong { color: var(--cyan); }
.readiness-fed em {
  font-style: normal; color: var(--amber);
}

/* COPIED: hint / empty-line styles shared with the other manager
   modals (see ManagerView.css). */
.hint {
  font-size: 11px; color: var(--text-3); line-height: 1.5;
  padding: 0.6rem 0.75rem; margin-top: 0.4rem;
  background: var(--bg-3); border-inline-start: 3px solid var(--cyan); border-radius: 3px;
}
.enrolled-empty { font-family: var(--font-mono); font-size: 11px; color: var(--text-3); padding: 0.4rem 0; font-style: italic; }

/* Phone, copied from ManagerView.css's 600px block. */
@media (max-width: 600px) {
  .readiness-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .readiness-event-main {
    flex-direction: column;
  }
}
</style>
