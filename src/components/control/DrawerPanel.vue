<script setup>
import { uiText } from '../../lib/copy.js'
// P8 secondary-surfaces drawer. Closed by default in ControlViewV2 (the
// whole panel is v-if-gated there), so a resting Live canvas carries none
// of this markup, that's the #9 subtraction. Within the drawer only one
// section is open at a time, and each section's heavy child/fetch is
// deferred until its first open. Reserves/audit use the same endpoints
// the old single-pool Control Room did (/reserves, /audit-recent);
// broadcast reuses BroadcastModal; sponsor reuses SponsorLogosManager.
//
// Late entry (LateEntryModal) and the Super Final panels (dive-offs,
// Appendix 3 §6, and the synchro reserve pool, §5.1) live here too. The
// cutover to the Stage-Rail Control Room left both with no way in, and
// the server still refuses to seed the semi or rank the Super Final
// while an H2H pair is tied, so a tie stalled the whole thing. This drawer
// is its own lazy chunk, so they cost the live board nothing.
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useAuthStore } from '@/stores/auth'
import BroadcastModal from '@/components/control/BroadcastModal.vue'
import SponsorLogosManager from '@/components/manager/SponsorLogosManager.vue'
import LateEntryModal from '@/components/control/LateEntryModal.vue'
import SuperFinalPanels from '@/components/control/SuperFinalPanels.vue'
import { showSuccess, showError } from '@/composables/useNotify'

const props = defineProps({ event: { type: Object, default: null } })
// roster-changed: a promotion moved someone into the start order, so the
// Control Room re-reads that pool's queue.
const emit = defineEmits(['close', 'roster-changed'])

const auth = useAuthStore()
const panelEl = ref(null)
const broadcastModal = ref(null)

// One section open at a time, the heavy child mounts only on first open.
const openSection = ref('')
const broadcastMounted = ref(false)
function toggle(section) {
  openSection.value = openSection.value === section ? '' : section
  if (openSection.value === 'reserves' && !reservesLoaded.value) loadReserves()
  if (openSection.value === 'audit' && !auditLoaded.value) loadAudit()
  if (openSection.value === 'superfinal') nextTick(() => superFinal.value?.reload())
}

// --- Late entry: a diver who turns up after entries closed. Not once
// the event's finished.
const lateOpen = ref(false)
const canLateEnter = computed(() => !!props.event && props.event.status !== 'Completed')
function onLateAdded() {
  showSuccess(uiText('Late entry added.'))
  if (props.event) emit('roster-changed', props.event.id)
}

// --- Super Final: only the stages that have dive-offs or a reserve pool.
const superFinal = ref(null)
const isSuperFinalStage = computed(() =>
  ['super_final_h2h', 'super_final_semi'].includes(props.event?.event_format),
)
function onSuperFinalRefresh() {
  if (props.event) emit('roster-changed', props.event.id)
}

// --- Broadcast: lazy-mount the intact chooser, then open it imperatively
async function launchBroadcast() {
  broadcastMounted.value = true
  await nextTick()
  broadcastModal.value?.open()
}

// --- Reserves (GET /reserves + POST /promote, reused verbatim) ---
const reserves = ref([])
const reservesLoading = ref(false)
const reservesLoaded = ref(false)
const promoting = ref(null)
async function loadReserves() {
  if (!props.event) return
  reservesLoading.value = true
  try {
    const r = await auth.apiFetch(`/api/events/${props.event.id}/reserves`)
    reserves.value = Array.isArray(r.reserves) ? r.reserves : []
  } catch {
    reserves.value = []
  } finally {
    reservesLoading.value = false
    reservesLoaded.value = true
  }
}
async function promote(competitorId) {
  if (!props.event) return
  promoting.value = competitorId
  try {
    const res = await auth.apiFetch(
      `/api/events/${props.event.id}/reserves/${competitorId}/promote`,
      { method: 'POST', body: JSON.stringify({}) },
    )
    showSuccess(
      res.replaced_name
        ? uiText('Promoted to slot #{0}, replacing {1}.', res.display_order, res.replaced_name)
        : uiText('Promoted to slot #{0}.', res.display_order),
    )
    emit('roster-changed', props.event.id)
    await loadReserves()
  } catch (err) {
    showError(uiText('Failed to promote: {0}', err.message))
  } finally {
    promoting.value = null
  }
}

// --- Audit (GET /audit-recent, reused verbatim) ---
const auditRows = ref([])
const auditLoading = ref(false)
const auditLoaded = ref(false)
async function loadAudit() {
  if (!props.event) return
  auditLoading.value = true
  try {
    const rows = await auth.apiFetch(`/api/events/${props.event.id}/audit-recent?limit=10`)
    auditRows.value = Array.isArray(rows) ? rows : []
  } catch {
    auditRows.value = []
  } finally {
    auditLoading.value = false
    auditLoaded.value = true
  }
}

// --- a11y: Escape closes, focus moves in on open, restores on unmount ---
let prevFocus = null
function onKeydown(e) {
  if (e.key === 'Escape') {
    // A dialog opened from in here (late entry, a dive-off) takes the
    // Escape itself; closing the drawer as well would unmount it midway.
    if (document.querySelector('[aria-modal="true"]')) return
    e.stopPropagation()
    emit('close')
  }
}
onMounted(async () => {
  prevFocus = document.activeElement
  document.addEventListener('keydown', onKeydown, true)
  await nextTick()
  panelEl.value?.focus()
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true)
  if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus()
})
</script>

<template>
  <div class="cv2-drawer-overlay" @mousedown.self="emit('close')">
    <aside
      ref="panelEl"
      class="cv2-drawer"
      role="dialog"
      :aria-label="$msg('Tools and secondary surfaces')"
      tabindex="-1"
    >
      <header class="cv2-drawer-head">
        <h2 class="cv2-drawer-title">{{ $msg('Tools') }}</h2>
        <button type="button" class="cv2-drawer-close" :aria-label="$msg('Close drawer')" @click="emit('close')">✕</button>
      </header>

      <!-- BROADCAST -->
      <section class="cv2-drawer-section">
        <button
          type="button"
          class="cv2-drawer-row"
          :aria-expanded="openSection === 'broadcast'"
          @click="toggle('broadcast')"
        >
          <span>{{ $msg('📡 Broadcast') }}</span><span aria-hidden="true">{{ openSection === 'broadcast' ? '▾' : '▸' }}</span>
        </button>
        <div v-if="openSection === 'broadcast'" class="cv2-drawer-body cv2-drawer-broadcast">
          <p class="cv2-drawer-hint">{{ $msg('Pick the audience and start the projector / venue-bridge feed.') }}</p>
          <button type="button" class="cv2-drawer-action" @click="launchBroadcast">{{ $msg('Open broadcast chooser') }}</button>
          <BroadcastModal v-if="broadcastMounted" ref="broadcastModal" :event="event" />
        </div>
      </section>

      <!-- RESERVES -->
      <section class="cv2-drawer-section">
        <button
          type="button"
          class="cv2-drawer-row"
          :aria-expanded="openSection === 'reserves'"
          @click="toggle('reserves')"
        >
          <span>{{ $msg('🔁 Reserves') }}</span><span aria-hidden="true">{{ openSection === 'reserves' ? '▾' : '▸' }}</span>
        </button>
        <div v-if="openSection === 'reserves'" class="cv2-drawer-body cv2-drawer-reserves">
          <p v-if="reservesLoading" class="cv2-drawer-hint">{{ $msg('Loading reserves…') }}</p>
          <p v-else-if="!reserves.length" class="cv2-drawer-hint">{{ $msg('No reserves waiting.') }}</p>
          <ul v-else class="cv2-drawer-list">
            <li v-for="r in reserves" :key="r.competitor_id" class="cv2-drawer-item">
              <span>{{ r.full_name || r.name }}</span>
              <button
                type="button"
                class="cv2-drawer-promote"
                :disabled="promoting === r.competitor_id"
                @click="promote(r.competitor_id)"
              >{{ promoting === r.competitor_id ? '…' : $msg('Promote') }}</button>
            </li>
          </ul>
        </div>
      </section>

      <!-- LATE ENTRY -->
      <section v-if="canLateEnter" class="cv2-drawer-section">
        <button
          type="button"
          class="cv2-drawer-row"
          :aria-expanded="openSection === 'late'"
          @click="toggle('late')"
        >
          <span>{{ $msg('➕ Late entry') }}</span><span aria-hidden="true">{{ openSection === 'late' ? '▾' : '▸' }}</span>
        </button>
        <div v-if="openSection === 'late'" class="cv2-drawer-body">
          <p class="cv2-drawer-hint">{{ $msg('A diver who arrived after entries closed. They join the queue for every round.') }}</p>
          <button type="button" class="cv2-drawer-action" @click="lateOpen = true">{{ $msg('Add a late diver…') }}</button>
        </div>
        <LateEntryModal :open="lateOpen" :event="event" @close="lateOpen = false" @added="onLateAdded" />
      </section>

      <!-- SUPER FINAL -->
      <section v-if="isSuperFinalStage" class="cv2-drawer-section">
        <button
          type="button"
          class="cv2-drawer-row"
          :aria-expanded="openSection === 'superfinal'"
          @click="toggle('superfinal')"
        >
          <span>{{ $msg('🏆 Super Final') }}</span><span aria-hidden="true">{{ openSection === 'superfinal' ? '▾' : '▸' }}</span>
        </button>
        <div v-if="openSection === 'superfinal'" class="cv2-drawer-body cv2-drawer-superfinal">
          <SuperFinalPanels ref="superFinal" :event="event" @refresh="onSuperFinalRefresh" />
        </div>
      </section>

      <!-- AUDIT -->
      <section class="cv2-drawer-section">
        <button
          type="button"
          class="cv2-drawer-row"
          :aria-expanded="openSection === 'audit'"
          @click="toggle('audit')"
        >
          <span>{{ $msg('📝 Recent audit') }}</span><span aria-hidden="true">{{ openSection === 'audit' ? '▾' : '▸' }}</span>
        </button>
        <div v-if="openSection === 'audit'" class="cv2-drawer-body cv2-drawer-audit">
          <p v-if="auditLoading" class="cv2-drawer-hint">{{ $msg('Loading…') }}</p>
          <p v-else-if="!auditRows.length" class="cv2-drawer-hint">{{ $msg('No recent activity.') }}</p>
          <ul v-else class="cv2-drawer-list">
            <li v-for="(row, i) in auditRows" :key="row.id || i" class="cv2-drawer-audit-row">
              {{ row.summary || row.action || row.description || $msg('Activity') }}
            </li>
          </ul>
        </div>
      </section>

      <!-- SPONSOR -->
      <section class="cv2-drawer-section">
        <button
          type="button"
          class="cv2-drawer-row"
          :aria-expanded="openSection === 'sponsor'"
          @click="toggle('sponsor')"
        >
          <span>{{ $msg('🎨 Sponsor branding') }}</span><span aria-hidden="true">{{ openSection === 'sponsor' ? '▾' : '▸' }}</span>
        </button>
        <div v-if="openSection === 'sponsor'" class="cv2-drawer-body cv2-drawer-sponsor">
          <SponsorLogosManager v-if="event && event.meet_id" :meet-id="event.meet_id" />
          <p v-else class="cv2-drawer-hint">{{ $msg('This event isn\'t linked to a meet, so there\'s no sponsor branding to manage.') }}</p>
        </div>
      </section>
    </aside>
  </div>
</template>

<style scoped>
.cv2-drawer-overlay {
  position: fixed; inset: 0; z-index: 60;
  background: rgba(0, 0, 0, 0.45);
  display: flex; justify-content: flex-end;
}
.cv2-drawer {
  width: min(420px, 92vw); height: 100%; overflow-y: auto;
  background: var(--bg-2); border-inline-start: 1px solid var(--border-2);
  padding: 1.25rem; outline: none;
}
.cv2-drawer-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 1rem; }
.cv2-drawer-title { margin: 0; font-family: var(--font-display); font-size: 18px; font-weight: 700; color: var(--fg); }
.cv2-drawer-close {
  border: 1px solid var(--border-2); background: transparent; color: var(--text-2);
  border-radius: var(--radius-sm); width: 2rem; height: 2rem; cursor: pointer;
}
.cv2-drawer-close:hover { color: var(--fg); }
.cv2-drawer-section { border-top: 1px solid var(--border-2); }
.cv2-drawer-row {
  display: flex; align-items: center; justify-content: space-between; width: 100%;
  padding: 0.85rem 0.25rem; border: none; background: transparent; cursor: pointer;
  font-family: var(--font-display); font-size: 14px; font-weight: 600; color: var(--fg);
}
.cv2-drawer-row:hover { color: var(--cyan); }
.cv2-drawer-body { padding: 0.25rem 0.25rem 1rem; }
.cv2-drawer-hint { margin: 0 0 0.75rem; font-family: var(--font-mono); font-size: 12px; color: var(--text-3); }
.cv2-drawer-action {
  padding: 0.5rem 1rem; border-radius: var(--radius-sm);
  border: 1px solid var(--cyan); background: var(--cyan); color: var(--bg);
  font-family: var(--font-display); font-size: 13px; font-weight: 700; cursor: pointer;
}
.cv2-drawer-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.4rem; }
.cv2-drawer-item {
  display: flex; align-items: center; justify-content: space-between;
  font-family: var(--font-mono); font-size: 13px; color: var(--text-2);
  padding: 0.35rem 0.25rem;
}
.cv2-drawer-promote {
  padding: 0.25rem 0.65rem; border-radius: var(--radius-sm);
  border: 1px solid var(--green); background: transparent; color: var(--green);
  font-size: 12px; cursor: pointer;
}
.cv2-drawer-promote:disabled { opacity: 0.5; cursor: not-allowed; }
.cv2-drawer-audit-row {
  font-family: var(--font-mono); font-size: 12px; color: var(--text-3);
  padding: 0.3rem 0.25rem; border-bottom: 1px solid var(--border-2);
}

/* SuperFinalPanels brings the old Control Room's reserves-panel markup,
   whose styles went with ControlView.css at the cutover. Just enough to
   lay it out in the drawer. */
.cv2-drawer-superfinal :deep(.reserves-panel) { display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 1rem; }
.cv2-drawer-superfinal :deep(.reserves-head) {
  display: flex; align-items: center; gap: 0.5rem;
  font-family: var(--font-display); font-size: 13px; font-weight: 700; color: var(--fg);
}
.cv2-drawer-superfinal :deep(.reserves-head-count) { font-family: var(--font-mono); font-size: 12px; color: var(--text-3); }
.cv2-drawer-superfinal :deep(.reserves-list) { display: flex; flex-direction: column; gap: 0.4rem; }
.cv2-drawer-superfinal :deep(.reserves-row) {
  display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
  padding: 0.4rem 0.25rem; border-bottom: 1px solid var(--border-2);
}
.cv2-drawer-superfinal :deep(.reserves-row-head) { display: flex; align-items: center; gap: 0.5rem; min-width: 0; }
.cv2-drawer-superfinal :deep(.reserves-row-pos) {
  flex: none; width: 1.4rem; height: 1.4rem; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 700;
}
.cv2-drawer-superfinal :deep(.reserves-row-name) { font-size: 13px; color: var(--text-2); }

/* Phone: drawer turns into a bottom sheet (dvh-bound, safe-area padded)
   so it stays thumb-reachable and never forces a horizontal scrollbar. */
@media (max-width: 600px) {
  .cv2-drawer-overlay { align-items: flex-end; }
  .cv2-drawer {
    width: 100%;
    height: auto;
    max-height: 85vh;
    max-height: 85dvh;
    border-inline-start: 0;
    border-top: 1px solid var(--border-2);
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
    padding-bottom: calc(1.25rem + env(safe-area-inset-bottom, 0px));
  }
}
</style>
