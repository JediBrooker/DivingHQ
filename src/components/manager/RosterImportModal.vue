<script setup>
import { uiText } from '../../lib/copy.js'
/* RosterImportModal handles per-event roster CSV import.
 * Extracted from ManagerView.vue. Manager pastes a CSV, backend
 * parses it, looks up each diver by username, validates dives in
 * the directory, and bulk-creates dive list rows. Per-row errors
 * are reported without failing the whole import.
 *
 * Mount contract: the parent mounts this with v-if keyed on the
 * target event, so every open starts from a blank CSV (same as
 * the old openRosterImport() reset).
 *
 * State boundary: csv / busy / preview / result / error are OWNED
 * here. Preview-then-confirm both hit the same endpoint (preview:
 * true flag); nothing in the parent's event list needs patching
 * afterwards, so the only emit is `close`.
 */
import { ref, computed } from 'vue'
import { useAuthStore } from '@/stores/auth'
import BaseModal from '@/components/BaseModal.vue'
import ModalHeader from '@/components/control/ModalHeader.vue'

const props = defineProps({
  event: { type: Object, required: true },
})
defineEmits(['close'])

const auth = useAuthStore()

const rosterCsv = ref('')
const rosterBusy = ref(false)
const rosterResult = ref(null)   // { added, skipped, errors }
const rosterPreview = ref(null)
const rosterPreviewSource = ref('')
const rosterErr = ref('')
const rosterPreviewReady = computed(() =>
  !!rosterPreview.value && rosterPreviewSource.value === rosterCsv.value,
)

async function previewRosterImport() {
  if (!rosterCsv.value.trim()) {
    rosterErr.value = uiText('Paste a CSV first')
    return
  }
  rosterBusy.value = true
  rosterErr.value = ''
  rosterResult.value = null
  rosterPreview.value = null
  try {
    rosterPreview.value = await auth.apiFetch(
      `/api/events/${props.event.id}/roster/import`,
      { method: 'POST', body: JSON.stringify({ csv: rosterCsv.value, preview: true }) },
    )
    rosterPreviewSource.value = rosterCsv.value
  } catch (err) {
    rosterErr.value = err.message
  } finally {
    rosterBusy.value = false
  }
}

async function submitRosterImport() {
  if (!rosterPreviewReady.value) {
    rosterErr.value = uiText('Preview the current CSV before importing')
    return
  }
  rosterBusy.value = true
  rosterErr.value = ''
  rosterResult.value = null
  try {
    rosterResult.value = await auth.apiFetch(
      `/api/events/${props.event.id}/roster/import`,
      { method: 'POST', body: JSON.stringify({ csv: rosterCsv.value }) },
    )
    rosterPreview.value = null
    rosterPreviewSource.value = ''
  } catch (err) {
    rosterErr.value = err.message
  } finally {
    rosterBusy.value = false
  }
}

// Build a sample CSV header that matches the event's round count,
// just so the manager has a starting template.
function rosterTemplateHeader(ev) {
  if (!ev) return ''
  const rounds = ev.total_rounds || 6
  const cols = ['username']
  if (ev.event_type === 'synchro_pair') cols.push('partner_username')
  for (let n = 1; n <= rounds; n++) {
    cols.push(`round_${n}_code`, `round_${n}_pos`)
  }
  return cols.join(',')
}
</script>

<template>
  <BaseModal max-width="720px" @close="$emit('close')">
    <template #default="{ titleId }">
      <ModalHeader :title-id="titleId" :title="$t('manager.modals.roster_import_section_label')" :subtitle="event?.name" @close="$emit('close')" />
      <div class="lb-body">
    <p class="hint" style="margin-bottom:0.75rem">
      {{ $msg('Paste a CSV with one diver per row. First row must be a header. Required columns:') }} <code>{{ $msg('username') }}</code>,
      <code>round_1_code</code>, <code>round_1_pos</code>, …
      <span v-if="event?.event_type === 'synchro_pair'">
        {{ $msg('Synchro events also accept') }} <code>partner_username</code>.
      </span>
      {{ $msg('Existing dive list rows for the same diver + round are overwritten (idempotent re-runs).') }}
    </p>

    <div class="field">
      <label class="label">{{ $msg('Template header for this event') }}</label>
      <input class="input mono"
             type="text"
             :value="rosterTemplateHeader(event)"
             readonly
             style="font-size:11px"
             v-tip="$msg('Click to select; copy as the first row of your CSV')">
    </div>

    <div class="field">
      <label class="label">CSV</label>
      <textarea
        class="input mono"
        v-model="rosterCsv"
        rows="10"
        style="font-size:12px"
        :placeholder="'username,round_1_code,round_1_pos,round_2_code,round_2_pos\nphoenix.patel,5132,D,107,B\n...'"
      ></textarea>
    </div>

    <div v-if="rosterErr" class="msg msg-error">{{ rosterErr }}</div>

    <div v-if="rosterPreview" class="roster-result roster-preview">
      <div class="msg msg-warn" v-if="!rosterPreviewReady">
        {{ $msg('CSV changed after preview — preview again before importing.') }}
      </div>
      <div class="msg msg-success" v-else>
        {{ $msg('Preview ready:') }}
        <strong>{{ rosterPreview.added }}</strong>
        {{ rosterPreview.added === 1 ? $msg('diver') : $msg('divers') }},
        <strong>{{ rosterPreview.rounds_written }}</strong>
        {{ rosterPreview.rounds_written === 1 ? $msg('round') : $msg('rounds') }} {{ $msg('to write') }}<span v-if="rosterPreview.skipped">{{ $msg(', skipped') }} {{ rosterPreview.skipped }}</span>.
      </div>
      <div v-if="rosterPreview.rows?.length" class="roster-preview-list">
        <div v-for="(row, i) in rosterPreview.rows.slice(0, 8)" :key="`${row.username}-${i}`" class="roster-preview-row">
          <span class="roster-preview-name">
            {{ row.full_name || row.username }}
            <em v-if="row.partner_name">{{ $msg('with') }} {{ row.partner_name }}</em>
          </span>
          <span class="roster-preview-actions">
            {{ row.rounds.filter(r => r.action === 'insert').length }} {{ $msg('new ·') }}
            {{ row.rounds.filter(r => r.action === 'update').length }} {{ $msg('update') }}
          </span>
        </div>
        <div v-if="rosterPreview.rows.length > 8" class="hint">
          {{ $msg('Showing first 8 of') }} {{ rosterPreview.rows.length }} {{ $msg('rows.') }}
        </div>
      </div>
      <div v-if="rosterPreview.errors?.length" class="roster-errors">
        <div class="teams-section-label" style="margin-top:0.6rem">{{ rosterPreview.errors.length }} {{ $msg('preview error(s)') }}</div>
        <ul class="roster-error-list">
          <li v-for="(e, i) in rosterPreview.errors" :key="i">
            <strong>{{ e.username }}</strong>: {{ e.error }}
          </li>
        </ul>
      </div>
    </div>

    <div v-if="rosterResult" class="roster-result">
      <div class="msg msg-success">
        {{ $msg('Added / updated rosters for') }} <strong>{{ rosterResult.added }}</strong>
        {{ rosterResult.added === 1 ? $msg('diver') : $msg('divers') }}
        {{ $msg('and') }} <strong>{{ rosterResult.rounds_written }}</strong>
        {{ rosterResult.rounds_written === 1 ? $msg('round') : $msg('rounds') }}<span v-if="rosterResult.skipped">{{ $msg(', skipped') }} {{ rosterResult.skipped }}</span>.
      </div>
      <div v-if="rosterResult.errors?.length" class="roster-errors">
        <div class="teams-section-label" style="margin-top:0.6rem">{{ rosterResult.errors.length }} {{ $msg('row error(s)') }}</div>
        <ul class="roster-error-list">
          <li v-for="(e, i) in rosterResult.errors" :key="i">
            <strong>{{ e.username }}</strong>: {{ e.error }}
          </li>
        </ul>
      </div>
    </div>

    <div style="display:flex;justify-content:flex-end;gap:0.5rem;margin-top:1rem">
      <button class="btn btn-ghost btn-sm" @click="$emit('close')">{{ $t('manager.modals.done') }}</button>
      <button class="btn btn-ghost btn-sm"
              :disabled="rosterBusy || !rosterCsv.trim()"
              @click="previewRosterImport">
        {{ rosterBusy ? $msg('Checking…') : $msg('Preview changes') }}
      </button>
      <button class="btn btn-primary btn-sm"
              :disabled="rosterBusy || !rosterPreviewReady"
              @click="submitRosterImport">
        {{ rosterBusy ? $t('manager.modals.roster_importing') : $msg('Confirm import') }}
      </button>
    </div>
      </div>
    </template>
  </BaseModal>
</template>

<style scoped>
/* Roster styles moved here from ManagerView.css (the .roster-* rules
   are exclusive to this modal). .teams-section-label and .hint are
   copies of the ManagerView.css ones, shared with the teams /
   federations / readiness modals and the rest of the manager page. */

.roster-result { margin-top: 0.75rem; }
.roster-preview-list {
  display: flex; flex-direction: column; gap: 0.35rem;
  margin-top: 0.55rem;
}
.roster-preview-row {
  display: flex; align-items: center; justify-content: space-between;
  gap: 0.75rem; padding: 0.4rem 0.55rem;
  border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--bg-3);
}
.roster-preview-name {
  min-width: 0; font-family: var(--font-display); font-size: 12px;
  font-weight: 700; color: var(--text);
}
.roster-preview-name em {
  display: block; margin-top: 0.1rem;
  font-family: var(--font-mono); font-size: 10.5px;
  font-style: normal; color: var(--text-3);
}
.roster-preview-actions {
  flex-shrink: 0; font-family: var(--font-mono); font-size: 10.5px;
  color: var(--cyan);
}
.roster-errors {
  margin-top: 0.4rem;
  background: var(--bg-3); border: 1px solid var(--border);
  border-inline-start: 3px solid var(--amber); border-radius: 3px;
  padding: 0.6rem 0.8rem;
}
.roster-error-list {
  list-style: disc; padding-inline-start: 1.25rem; margin: 0;
  font-family: var(--font-mono); font-size: 11.5px; color: var(--text-2);
  max-height: 200px; overflow-y: auto;
}
.roster-error-list li { margin: 0.15rem 0; }

/* COPIED: section label + hint blocks shared with the other
   manager modals (see ManagerView.css). */
.teams-section-label {
  font-family: var(--font-display); font-size: 10px; font-weight: 700;
  letter-spacing: 0.25em; text-transform: uppercase; color: var(--text-3);
  margin-bottom: 0.6rem;
}
.hint {
  font-size: 11px; color: var(--text-3); line-height: 1.5;
  padding: 0.6rem 0.75rem; margin-top: 0.4rem;
  background: var(--bg-3); border-inline-start: 3px solid var(--cyan); border-radius: 3px;
}
</style>
