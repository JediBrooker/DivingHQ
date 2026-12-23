<script setup>
import { uiText } from '../../lib/copy.js'
/* AdvanceStageModal is the stage-progression dialog (prelim/semi
 * to next stage), extracted from ManagerView.vue. Opened from a
 * Completed prelim/semifinal row's "Advance to next stage →"
 * button. The operator picks top N, reserves, and dive-order mode,
 * with a live preview of the World Aquatics tie-break ranking
 * before seeding.
 *
 * Mount contract: the parent mounts this with v-if keyed on the
 * parent (feeder) event, so every open re-fetches the preview
 * (same as the old openAdvanceModal()). The body scroll lock
 * stays in the parent, keyed off the same open condition.
 *
 * State boundary: child/ranked/topN/reserves/diveOrder/loading/
 * error are OWNED here. A successful advance emits `advanced`,
 * the parent reloads its event list (statuses + rosters changed
 * server-side), then `close`.
 */
import { ref } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { showSuccess } from '@/composables/useNotify'
import { RULE_REFERENCES } from '@/lib/ruleReferences'
import BaseModal from '@/components/BaseModal.vue'
import ModalHeader from '@/components/control/ModalHeader.vue'

const props = defineProps({
  // The FEEDER event (preliminary or semifinal) being advanced.
  event: { type: Object, required: true },
})
const emit = defineEmits(['close', 'advanced'])

const auth = useAuthStore()

const advanceChild     = ref(null)
const advanceRanked    = ref([])
const advanceTopN      = ref(props.event.advance_count || 12)
// Default 4 reserves, typical at WA-sanctioned events so the
// referee has a buffer if multiple primaries withdraw before
// the next stage begins. Operator can override per advance.
const advanceReserves  = ref(4)
// World Aquatics Article 4.1.8 (semi) + 4.1.10 (subsequent
// stages): both semi-final and final use REVERSE-RANK start
// order based on the previous stage's results. Default the
// dive_order picker to 'reverse' regardless of stage, but the
// operator can still override to 'inherit' or 'random' for
// non-WA-sanctioned events.
const advanceDiveOrder = ref('reverse')   // 'inherit' | 'reverse' | 'random'
const advanceLoading   = ref(false)
const advanceErr       = ref('')

async function loadAdvancePreview() {
  advanceLoading.value = true
  try {
    const preview = await auth.apiFetch(`/api/events/${props.event.id}/advance/preview`)
    advanceChild.value  = preview.child
    advanceRanked.value = Array.isArray(preview.ranked) ? preview.ranked : []
    if (!advanceChild.value) {
      advanceErr.value = uiText('No downstream event linked. Create the next stage event first.')
    }
  } catch (err) {
    advanceErr.value = err.message || uiText('Failed to load preview')
  } finally {
    advanceLoading.value = false
  }
}
// Initial load on mount, same cadence as the old open handler.
loadAdvancePreview()

async function confirmAdvance() {
  advanceErr.value = ''
  const topN = parseInt(advanceTopN.value)
  const reserves = parseInt(advanceReserves.value) || 0
  if (!Number.isInteger(topN) || topN < 1) {
    advanceErr.value = uiText('Top N must be a positive integer')
    return
  }
  if (topN + reserves > advanceRanked.value.length) {
    advanceErr.value = uiText('Only {0} divers were scored — top + reserves can\'t exceed that', advanceRanked.value.length)
    return
  }
  advanceLoading.value = true
  try {
    const result = await auth.apiFetch(`/api/events/${props.event.id}/advance`, {
      method: 'POST',
      body: JSON.stringify({
        top_n: topN,
        reserves,
        dive_order: advanceDiveOrder.value,
      }),
    })
    const targetLabel = advanceChild.value?.format === 'final' ? 'final' : 'semi-final'
    showSuccess(
      (result.advanced === 1 ? uiText('Advanced {0} diver to the {1}', result.advanced, targetLabel) : uiText('Advanced {0} divers to the {1}', result.advanced, targetLabel)) +
      (result.reserves ? (result.reserves === 1 ? uiText(' (+{0} reserve)', result.reserves) : uiText(' (+{0} reserves)', result.reserves)) : '') +
      '.'
    )
    emit('advanced')
    emit('close')
  } catch (err) {
    advanceErr.value = err.message || uiText('Failed to advance')
  } finally {
    advanceLoading.value = false
  }
}
</script>

<template>
  <BaseModal max-width="640px" @close="$emit('close')">
    <template #default="{ titleId }">
      <ModalHeader :title-id="titleId" :title="$t('manager.modals.advance_title')" @close="$emit('close')" />
      <div class="lb-body">
      <p class="hint" style="margin-bottom:1rem">
        {{ $msg('Seed') }}
        <strong>{{
          advanceChild?.format === 'final' ? $msg('the final')
          : advanceChild?.format === 'semifinal' ? $msg('the semi-final')
          : $msg('the next stage')
        }}</strong>
        {{ $msg('from') }} <strong>"{{ event.name }}"</strong> {{ $msg('based on the World Aquatics tie-break ranking.') }}
        {{ RULE_REFERENCES.withdrawalAdvancement }}.
      </p>

      <div v-if="advanceErr" class="msg msg-error" style="margin-bottom:0.75rem">{{ advanceErr }}</div>
      <div v-if="advanceLoading" class="hint" style="margin-bottom:0.75rem">{{ $msg('Loading preview…') }}</div>

      <div v-if="!advanceLoading && advanceChild" class="advance-form">
        <div class="advance-field-row">
          <label class="advance-field">
            <span class="label">{{ $msg('Top N (primaries)') }}</span>
            <input class="input" type="number" min="1" max="50" v-model="advanceTopN">
          </label>
          <label class="advance-field">
            <span class="label">{{ $msg('Reserves') }}</span>
            <input class="input" type="number" min="0" max="50" v-model="advanceReserves">
            <span class="hint" style="margin-top:0.25rem">
              {{ $msg('Default 4 reserves (WA-typical buffer). Reserves carry forward but don\'t compete unless promoted from Control Room.') }}
            </span>
          </label>
        </div>

        <div class="advance-field" style="margin-top:1rem">
          <span class="label">{{ $msg('Dive order in') }} {{ advanceChild.format === 'final' ? $msg('the final') : $msg('the next stage') }}</span>
          <label class="advance-radio">
            <input type="radio" value="inherit" v-model="advanceDiveOrder">
            <span><strong>{{ $msg('Inherit') }}</strong> {{ $msg('— carry the parent\'s dive order forward, drop non-progressors.') }} <em>{{ $msg('Override for non-WA-sanctioned events.') }}</em></span>
          </label>
          <label class="advance-radio">
            <input type="radio" value="reverse" v-model="advanceDiveOrder">
            <span><strong>{{ $msg('Reverse') }}</strong> {{ $msg('— top diver dives last.') }} <em>{{ RULE_REFERENCES.stageStartOrder }}.</em></span>
          </label>
          <label class="advance-radio">
            <input type="radio" value="random" v-model="advanceDiveOrder">
            <span><strong>{{ $msg('Random') }}</strong> {{ $msg('— re-randomise primaries.') }}</span>
          </label>
        </div>

        <!-- Preview ranking -->
        <div class="advance-preview" v-if="advanceRanked.length">
          <div class="advance-preview-head">
            {{ $msg('Preview ·') }} {{ advanceRanked.length }} {{ advanceRanked.length === 1 ? $msg('scored diver') : $msg('scored divers') }}
          </div>
          <div v-for="(d, i) in advanceRanked" :key="d.competitor_id"
               :class="['advance-preview-row',
                        i < parseInt(advanceTopN) ? 'primary'
                        : i < parseInt(advanceTopN) + parseInt(advanceReserves) ? 'reserve'
                        : 'cut']">
            <span class="advance-rank">{{ d.rnk }}</span>
            <span class="advance-name">{{ d.full_name }}</span>
            <span class="advance-total">{{ Number(d.total).toFixed(2) }}</span>
            <span class="advance-tag">
              {{ i < parseInt(advanceTopN) ? '' :
                 i < parseInt(advanceTopN) + parseInt(advanceReserves) ? $msg('Reserve {0}', i - parseInt(advanceTopN) + 1) :
                 $msg('cut') }}
            </span>
          </div>
        </div>

        <div style="display:flex;gap:0.5rem;margin-top:1.25rem">
          <button type="button" class="btn btn-ghost" @click="$emit('close')">{{ $t('manager.modals.cancel') }}</button>
          <button type="button" class="btn btn-primary" :disabled="advanceLoading"
                  @click="confirmAdvance">
            {{ advanceLoading ? $t('manager.modals.advance_loading') : $t('manager.modals.advance_submit') }}
          </button>
        </div>
      </div>
      </div>
    </template>
  </BaseModal>
</template>

<style scoped>
/* Advance styles MOVED from ManagerView.css (exclusive to this
   modal, .modal-advance / .advance-field* / .advance-radio /
   .advance-preview*). The old green .advance-btn row button is
   gone from the view too, nothing renders it any more. The .hint
   block is COPIED from ManagerView.css (shared with the rest of
   the manager page); .modal/.modal-backdrop are global (app.css). */

/* Advance to next stage modal layout. The right side surfaces
   a live preview of the ranked divers split into Primaries /
   Reserves / Cut so the operator can see exactly who'll
   progress before clicking the button. */
.advance-form { display:flex; flex-direction:column; gap:0.75rem; }
.advance-field-row { display:flex; gap:0.75rem; }
.advance-field { display:flex; flex-direction:column; flex:1; }
.advance-field .label { margin-bottom:0.4rem; }
.advance-radio {
  display:flex; align-items:flex-start; gap:0.5rem;
  padding:0.5rem 0.6rem; border:1px solid var(--border); border-radius:var(--radius-sm);
  margin-top:0.4rem; cursor:pointer; font-size:13px;
}
.advance-radio:hover { border-color: var(--cyan); }
.advance-radio input { margin-top:3px; }
.advance-radio em { color:var(--text-3); font-style:italic; }

.advance-preview {
  margin-top:1rem;
  border:1px solid var(--border); border-radius:var(--radius-sm);
  max-height:280px; overflow-y:auto;
  background:var(--bg-3);
}
.advance-preview-head {
  padding:0.5rem 0.75rem;
  font-family:var(--font-display); font-size:11px; font-weight:700;
  letter-spacing:0.08em; text-transform:uppercase; color:var(--cyan);
  border-bottom:1px solid var(--border);
  position:sticky; top:0; background:var(--bg-3); z-index:1;
}
.advance-preview-row {
  display:grid; grid-template-columns: 38px 1fr 60px 80px;
  align-items:center; gap:0.5rem;
  padding:0.4rem 0.75rem;
  border-top:1px solid var(--border);
  font-family:var(--font-mono); font-size:12px;
}
.advance-preview-row:first-of-type { border-top:none; }
.advance-preview-row.primary { color:var(--text); }
.advance-preview-row.primary .advance-rank { color:var(--cyan); font-weight:bold; }
.advance-preview-row.reserve {
  color:var(--text-2);
  background:rgba(255, 200, 87, 0.04);
}
.advance-preview-row.reserve .advance-rank { color:#ffc857; }
.advance-preview-row.cut { color:var(--text-3); opacity:0.6; }
.advance-rank { text-align:center; }
.advance-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.advance-total { text-align: end; font-variant-numeric:tabular-nums; }
.advance-tag {
  text-align: end; font-size:10px; text-transform:uppercase;
  letter-spacing:0.06em; color:#ffc857;
}
.advance-preview-row.cut .advance-tag { color:var(--text-3); }

/* COPIED: hint block shared with the rest of the manager page
   (see ManagerView.css). */
.hint {
  font-size: 11px; color: var(--text-3); line-height: 1.5;
  padding: 0.6rem 0.75rem; margin-top: 0.4rem;
  background: var(--bg-3); border-inline-start: 3px solid var(--cyan); border-radius: 3px;
}

/* Phone, copied from ManagerView.css's 600px block. */
@media (max-width: 600px) {
  /* Advance preview rows: 38+60+80 = 178px of fixed cols is too
     greedy on 360px, so let the name eat the row. Rank pins to
     the left and tag/total wrap underneath. */
  .advance-preview-row {
    grid-template-columns: 32px 1fr auto;
    row-gap: 0.15rem;
    column-gap: 0.4rem;
    padding: 0.45rem 0.6rem;
  }
  .advance-preview { max-height: 220px; }
}
</style>
