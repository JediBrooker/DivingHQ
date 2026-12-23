<script setup>
import { uiText } from '../lib/copy.js'
import { ref, computed, watch, onMounted, onUnmounted, defineAsyncComponent } from 'vue'
import { RouterLink } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '@/stores/auth'
import { useClubScope, templateScopeQuery } from '@/composables/useClubScope'
import { localInputToIso, isoToLocalInput, dateOnly, dateOnlyToLocalDate } from '@/lib/dateInputs'
import { idbInvalidate } from '@/lib/idbCache'
import { DIVE_DIRECTORY_TTL_MS } from '@/lib/cache-policy'
import { confirmAction } from '@/composables/useConfirm'
import { showSuccess, showError } from '@/composables/useNotify'
import StatusPill from '@/components/StatusPill.vue'
import SuperFinalModals from '@/components/manager/SuperFinalModals.vue'
import AdvanceStageModal from '@/components/manager/AdvanceStageModal.vue'
import RoundDivesEditor from '@/components/manager/RoundDivesEditor.vue'
import { useCanEditFees } from '@/composables/useCanEditFees'
import { filterStandardTemplates } from '@/lib/standard-templates'
import {
  newRoundSection, roundSectionsTotal, sectionsFromRoundRules, roundRulesFromSections,
  blankRoundSlots, roundDivesPayload,
} from '@/lib/event-form'
import { RULE_REFERENCES } from '@/lib/ruleReferences'
import { useBodyScrollLock } from '@/composables/useBodyScrollLock'

// Split out of the Manager chunk: each of these only mounts behind a v-if
// (a row's overflow menu, a meet's Edit / Readiness button) or, for the fee
// panels, inside the edit form and only while payments is on. None holds a
// template ref. AdvanceStageModal and SuperFinalModals stay static on
// purpose: they're meet-day stage steps, and a Manager tab left open across
// a deploy mustn't find its chunk gone.
const RosterImportModal = defineAsyncComponent(() => import('@/components/manager/RosterImportModal.vue'))
const MeetReadinessModal = defineAsyncComponent(() => import('@/components/manager/MeetReadinessModal.vue'))
const TeamsEnrolmentModal = defineAsyncComponent(() => import('@/components/manager/TeamsEnrolmentModal.vue'))
const ParticipatingOrgsModal = defineAsyncComponent(() => import('@/components/manager/ParticipatingOrgsModal.vue'))
const EditMeetModal = defineAsyncComponent(() => import('@/components/manager/EditMeetModal.vue'))
const EntryFeeEditor = defineAsyncComponent(() => import('@/components/payments/EntryFeeEditor.vue'))
const LateFeeEditor = defineAsyncComponent(() => import('@/components/payments/LateFeeEditor.vue'))
const PenaltyFeesEditor = defineAsyncComponent(() => import('@/components/payments/PenaltyFeesEditor.vue'))
const EventPenaltiesPanel = defineAsyncComponent(() => import('@/components/payments/EventPenaltiesPanel.vue'))

const { t } = useI18n()
const auth = useAuthStore()
// Event fee panels: payments on, and an org role the fee routes accept.
const canEditFees = useCanEditFees()

const events = ref([])
const meets = ref([])

// Club admins without an org role only see their own club's meets
// (src/composables/useClubScope.js).
const { clubMode, isMyClubMeet, narrowEvents, templateScopeForMeet } = useClubScope()
const formErr = ref('')
const editErr = ref('')
// One composable instance locks the body whenever any of this
// view's modals is open. iOS Safari otherwise lets you drag the
// page around underneath. lockWhile gets called right next to
// each modal ref's declaration so the locking logic stays
// colocated; the composable's ref counter handles the nested-lock
// case fine (e.g. editing an event while a confirm dialog is also
// open).
const scrollLock = useBodyScrollLock()

const showCreateModal = ref(false)     // New Event form lives in a modal
// P10 Cluster 1: create-event form is an in-panel StageStep wizard
// (Details -> Rounds -> Structure -> Schedule & rules -> Review). Steps
// are v-show panels so every field stays mounted (createEvent reads
// them all on submit). Navigation is free, Next/Back never gated, and
// the only required-field check is a JS guard that jumps back to the
// right step.
const CREATE_STEPS = [uiText('Details'), uiText('Rounds'), uiText('Structure'), uiText('Schedule & rules'), uiText('Review')]
const createStep = ref(0)
const lastCreateStep = CREATE_STEPS.length - 1
const showCreateMeetModal = ref(false) // New Meet form (was inline)
const showEditModal = ref(false)
scrollLock.lockWhile(computed(() =>
  showCreateModal.value || showCreateMeetModal.value || showEditModal.value
))
// When a create/edit form is open it takes over the content area as
// a full CRM page (toolbar + lists hide) rather than a floating modal.
const formPageOpen = computed(() =>
  showCreateModal.value || showEditModal.value ||
  showCreateMeetModal.value || !!editingMeet.value
)

// Create form
const createName = ref('')
const createGender = ref('Female')
const createHeight = ref('')
const createJudges = ref(5)
const createType = ref('individual')
const createMeetId = ref('')           // optional, bundle this event into a meet

// Migration 039: operator-prescribed round dives. The old "Number
// of Rounds" dropdown is gone, total rounds is derived from this
// array's length now. Each entry: { dive_id|null, height|null }.
// Full editor (add/remove rows, dive-picker autocomplete, per-slot
// height override) lives in <RoundDivesEditor>; the array itself
// stays here so submit-time code paths and template hydration
// keep working untouched.
const createRoundDives = ref([])
// Derived total rounds. Existing template/code referencing
// `createRounds` keeps working without churn.
const createRounds = computed(() => createRoundDives.value.length)

// Dive directory: passed into BOTH <RoundDivesEditor> instances
// (Create + Edit forms) as a prop. The editor owns the per-row
// autocomplete UI, this view just hands it the data and forwards
// "new dive" requests to the sub-modal below.
//
// It's ~250 KB and cachedFetch always revalidates over the network,
// so it's loaded the first time a form opens rather than on every
// Manager visit. Once per mount, same as when it rode along on mount.
const diveDirectory = ref([])
let diveDirectoryLoading = null
function ensureDiveDirectory() {
  if (!diveDirectoryLoading) diveDirectoryLoading = loadDiveDirectory()
  return diveDirectoryLoading
}

async function loadDiveDirectory() {
  try {
    const result = await auth.cachedApiFetch('/api/dive-directory', {
      cache: { maxAgeMs: DIVE_DIRECTORY_TTL_MS, onUpdate: (fresh) => {
        if (Array.isArray(fresh)) diveDirectory.value = fresh
      } },
    })
    diveDirectory.value = Array.isArray(result.data) ? result.data : []
  } catch {
    diveDirectory.value = []
  }
}

// Template refs into the two editor instances so the
// Create-Dive sub-modal can call `applyDiveAtRow` after a
// successful POST. That keeps the editor responsible for
// formatting the picker label / metadata while the sub-modal
// stays a parent-owned affordance (also reachable from the
// dive-directory page).
const createRoundDivesEditor = ref(null)
const editRoundDivesEditor   = ref(null)

// "Add new dive" sub-modal: POSTs to /api/dive-directory and, on
// success, drops the new dive into the row that opened the picker.
// The editor emits `request-new-dive` ({ rowIdx }), we stash which
// editor asked and which row, open the modal, and on submit replay
// back into the editor via its exposed `applyDiveAtRow`.
const showCreateDiveModal = ref(false)
scrollLock.lockWhile(showCreateDiveModal)
const newDiveCtx          = ref(null)   // 'create' | 'edit', which editor asked
const newDiveRowIdx       = ref(-1)
const newDiveCode = ref('')
const newDiveHeight = ref('1m')
const newDivePosition = ref('B')
const newDiveDd = ref('')
const newDiveDescription = ref('')
const newDiveErr = ref('')
const newDiveBusy = ref(false)

function onRequestNewDive(ctx, { rowIdx }) {
  newDiveCtx.value    = ctx
  newDiveRowIdx.value = rowIdx
  newDiveCode.value = ''
  // Seed height from the event's chosen height when available so
  // the operator doesn't have to re-pick it.
  const evHeight = ctx === 'edit' ? editHeight.value : createHeight.value
  newDiveHeight.value = evHeight || '1m'
  newDivePosition.value = 'B'
  newDiveDd.value = ''
  newDiveDescription.value = ''
  newDiveErr.value = ''
  showCreateDiveModal.value = true
}
function closeCreateDiveModal() {
  showCreateDiveModal.value = false
}

async function submitCreateDive() {
  newDiveErr.value = ''
  if (!newDiveCode.value || !newDiveDd.value) {
    newDiveErr.value = uiText('Dive code and DD are required')
    return
  }
  newDiveBusy.value = true
  try {
    const heightNumeric = parseFloat(newDiveHeight.value)
    // Adding a dive invalidates the cached catalog so consumers
    // pick up the new row on next load.
    await idbInvalidate('/api/dive-directory')
    const created = await auth.apiFetch('/api/dive-directory', {
      method: 'POST',
      body: JSON.stringify({
        dive_code: newDiveCode.value.trim(),
        height:    heightNumeric,
        position:  newDivePosition.value,
        dd:        parseFloat(newDiveDd.value),
        description: newDiveDescription.value || null,
      }),
    })
    // Append to the local cache so the picker sees it without
    // a full reload.
    diveDirectory.value = [...diveDirectory.value, created]
    // Drop it into the opener row via the editor's exposed
    // `applyDiveAtRow` so label/meta formatting stays in one place.
    const editor = newDiveCtx.value === 'edit'
      ? editRoundDivesEditor.value
      : createRoundDivesEditor.value
    editor?.applyDiveAtRow(newDiveRowIdx.value, created)
    showCreateDiveModal.value = false
  } catch (err) {
    newDiveErr.value = err.message || uiText('Failed to create dive')
  } finally {
    newDiveBusy.value = false
  }
}

// Migration 031: sign-off policy + multi-board flag.
const createEnforceSignoff = ref(false) // hard gate, push or credential only
const createMixedHeight    = ref(false) // event spans multiple boards
const createIsRehearsal    = ref(false) // dry-run: no public archive / records / emails
// Help-popover toggles
const showSignoffHelp     = ref(false)
const showMixedHeightHelp = ref(false)

// Migration 013 additions: age group, scheduled start, event
// format (final / preliminary), prelim/final link, advance count,
// per-round DD limits.
//
// Age group / division is a single dropdown using <optgroup> for
// visual grouping, every option is reachable in a single click. The
// composite value space:
//
//   ''             → un-bracketed (historical default)
//   'junior:A'     → "Junior Group A"  (16-18, WA Article 13.2.2)
//   'junior:B'     → "Junior Group B"  (14-15, WA Article 13.2.1)
//   'junior:C'     → "Junior Group C"  (12-13, WA Article 13.3.1)
//   'junior:D'     → "Junior Group D"  (11 and under, extends the WA
//                                       scheme down per common
//                                       national-federation usage)
//   'age:masters'  → "Masters" (+ free-text suffix)
//   'open'         → "Open"
//   'other'        → free text
//
// The dropdown shows the age range alongside the WA group letter
// ("Group D, 11 and under") so the operator picks once and the
// mapping is visible. Stored format stays "Junior Group X" for
// backward compatibility with existing events.
//
// Older events stored numeric-range strings ("11 and under", "12/13"
// etc.). decomposeAgeGroup maps those onto the matching junior:*
// selection so the Edit modal shows the right WA Group when an old
// event is opened; composeAgeGroup only ever sees the choices the two
// dropdowns offer.
//
// Sub-inputs (Masters range, Other custom) only render when the
// matching option is picked. Gets composed into the existing
// events.age_group VARCHAR(40) on submit.
const createAgeChoice  = ref('')
const createAgeMasters = ref('')
const createAgeOther   = ref('')
const createAgeGroup   = computed(() => composeAgeGroup({
  choice:  createAgeChoice.value,
  masters: createAgeMasters.value,
  other:   createAgeOther.value,
}))
function composeAgeGroup({ choice, masters, other }) {
  if (!choice) return ''
  if (choice === 'open')         return 'Open'
  if (choice === 'other')        return (other || '').trim()
  if (choice === 'age:masters') {
    const m = (masters || '').trim()
    return m ? `Masters ${m}` : 'Masters'
  }
  const junior = choice.match(/^junior:([A-E])$/)
  if (junior) return `Junior Group ${junior[1]}`
  return ''
}
// Reverse-decompose a stored age_group string back into the dropdown
// selection so the Edit modal can hydrate. Best-effort, anything
// unrecognised falls into 'other' with the original text preserved.
function decomposeAgeGroup(value) {
  const v = (value || '').trim()
  if (!v)                   return { choice: '',             masters: '', other: '' }
  // Legacy numeric-range stored values map onto their WA Junior
  // Group equivalents so the Edit modal lights up the right
  // dropdown row when an old event gets opened. Article 13 anchors
  // A=16-18, B=14-15, C=12-13; D=11-and-under is a national-
  // federation extension that mirrors the WA naming convention
  // (see Diving Australia / USA Diving etc).
  if (v === '11 and under') return { choice: 'junior:D',     masters: '', other: '' }
  if (v === '12/13')        return { choice: 'junior:C',     masters: '', other: '' }
  if (v === '14/15')        return { choice: 'junior:B',     masters: '', other: '' }
  if (v === '16-18')        return { choice: 'junior:A',     masters: '', other: '' }
  if (v === 'Open')         return { choice: 'open',         masters: '', other: '' }
  const masters = v.match(/^Masters\b\s*(.*)$/i)
  if (masters) return { choice: 'age:masters', masters: masters[1] || '', other: '' }
  const junior = v.match(/^Junior Group\s+([A-E])$/i)
  if (junior) return { choice: `junior:${junior[1].toUpperCase()}`, masters: '', other: '' }
  return { choice: 'other', masters: '', other: v }
}
const createScheduledAt  = ref('')      // datetime-local string, '' = unscheduled
const createEntriesCloseAt = ref('')    // datetime-local string, '' = no deadline
const createFormat       = ref('final') // 'final' | 'preliminary'
const createParentEventId = ref('')     // set on a 'final' to link its prelim
const createAdvanceCount = ref(12)      // World Aquatics standard
const createDdLimitRounds = ref(0)      // 0 = no limit
const createDdLimitValue  = ref('')     // '' = no limit; numeric otherwise

// Round structure (migration 038). Empty array = legacy behaviour
// (use the dd_limit_* pair above). Populated = a list of sections,
// each with its own DD cap plus a min-distinct-groups rule. Mirrors
// real-world World Aquatics / Diving Australia bulletins, e.g. "4
// dives @ 7.6 from 4 different groups + 4 dives unlimited from 4
// different groups" → two sections with rounds=4 each, dd_limit=7.6
// and null, min_distinct_groups=4 on both.
//
// min_distinct_groups is independent of rounds, so an operator can
// also express "5 dives drawn from 4 different groups" (one group
// is allowed to repeat) or "1 dive from any group" (leave
// min_distinct_groups blank).
//
// The create and edit forms share the section helpers in
// src/lib/event-form.js; the template hands each one its own list.
const createRoundSections = ref([])
function addRoundSection(sections) {
  sections.push(newRoundSection(sections.length))
}
function removeRoundSection(sections, idx) {
  sections.splice(idx, 1)
}
const sectionsRoundsTotal = computed(() => roundSectionsTotal(createRoundSections.value))

// Event templates: saved form configurations the manager can apply
// to a fresh event with one click.
//
// Each one belongs to whoever saved it (migration 104) and nobody else
// sees it. An org editor works with the org's. In club mode it's the club
// or region hosting the meet the event is going into, so the strip
// follows the meet picker, and a club admin never lands on the org's list
// (which would only 403). No scope (club mode, no meet of theirs) means
// no strip and no Save button.
const eventTemplates = ref([])
const saveTemplateOpen = ref(false)
const saveTemplateName = ref('')
const saveTemplateBusy = ref(false)
const templateErr = ref('')

const templateScope = computed(() =>
  templateScopeForMeet(meets.value.find(m => m.id === createMeetId.value) || null))
// '' for the org, '?club_id=…' / '?region_id=…', null for none.
const templateQuery = computed(() => templateScopeQuery(templateScope.value))
// Whose list this is, over the strip. Matters for someone who runs two
// clubs, or a club and a region, and would otherwise not know which
// one's templates they're saving into.
const templateOwnerLabel = computed(() => {
  const s = templateScope.value
  if (s?.club_id) {
    const name = auth.clubAdminOf.find(c => c.id === s.club_id)?.name
    return name ? t('manager.templates.owner_named', { name }) : ''
  }
  if (s?.region_id) {
    const name = auth.regionAdminOf.find(r => r.id === s.region_id)?.name
    return name ? t('manager.templates.owner_named', { name }) : ''
  }
  return t('manager.templates.owner_org')
})

// Which scope eventTemplates was loaded for. Save and Delete go to that
// one, and a slow answer for a scope we've since left is dropped.
let eventTemplatesQuery
let eventTemplatesLoading = null
function loadEventTemplates(q) {
  eventTemplatesQuery = q
  eventTemplates.value = []
  if (q === null) return Promise.resolve()
  return auth.apiFetch(`/api/event-templates${q}`)
    .then((rows) => { if (eventTemplatesQuery === q) eventTemplates.value = rows })
    .catch(() => { if (eventTemplatesQuery === q) eventTemplates.value = [] })
}
// Saved templates only show inside the create form, so fetch them when
// it opens, and again only if the scope has moved since.
function ensureEventTemplates() {
  const q = templateQuery.value
  if (eventTemplatesLoading && q === eventTemplatesQuery) return eventTemplatesLoading
  eventTemplatesLoading = loadEventTemplates(q)
  return eventTemplatesLoading
}
// A club admin switching the form to another of their meets can land on
// a different club's (or region's) templates.
watch(templateQuery, () => {
  if (showCreateModal.value) ensureEventTemplates()
})

function applyEventTemplate(t) {
  const c = t.config || {}
  // Name is intentionally NOT pulled in, the saved name is usually a
  // season-specific label the manager wants to rewrite for the new
  // event. Everything else fills in though.
  if (c.gender)            createGender.value = c.gender
  if (c.height !== undefined) createHeight.value = c.height || ''
  if (c.number_of_judges)  createJudges.value = c.number_of_judges
  if (c.event_type)        createType.value = c.event_type
  if (c.age_group !== undefined) {
    // age_group is now a computed; decompose the stored string
    // back into its sub-refs so the structured dropdown picks
    // the right option.
    const parts = decomposeAgeGroup(c.age_group)
    createAgeChoice.value  = parts.choice
    createAgeMasters.value = parts.masters
    createAgeOther.value   = parts.other
  }
  if (c.event_format)      createFormat.value = c.event_format
  if (c.advance_count)     createAdvanceCount.value = c.advance_count
  if (c.dd_limit_rounds !== undefined)  createDdLimitRounds.value = c.dd_limit_rounds || 0
  if (c.dd_limit_value !== undefined)   createDdLimitValue.value = c.dd_limit_value ?? ''
  // Round structure (migration 038). When the template carries
  // round_rules, hydrate the editor; otherwise clear so the
  // form falls back to the legacy DD-limit pair.
  createRoundSections.value = sectionsFromRoundRules(c.round_rules)
  // Hydrate prescribed round dives if the template specifies any.
  // Most standard templates leave them blank, operator pins per
  // event. Templates that only carry total_rounds (the older shape)
  // get that many free slots, so the operator can pin specific dives
  // or leave them for diver choice.
  if (Array.isArray(c.round_dives) && c.round_dives.length) {
    createRoundDives.value = c.round_dives.map((slot) => ({
      dive_id: slot.dive_id || null,
      height:  slot.height ?? null,
      _label:  '',
      _meta:   null,
    }))
  } else if (c.total_rounds) {
    createRoundDives.value = blankRoundSlots(c.total_rounds)
  }
}

// Standard / "WA-aligned" templates surfaced in the modal. Filtered
// live by the operator's current Gender + Age Group so the strip
// only shows applicable rule shapes. Collapsed by default, the
// summary line shows the match count and expands on click so the
// strip doesn't dominate the top of the modal.
const suggestedStandardTemplates = computed(() =>
  filterStandardTemplates({
    gender: createGender.value,
    age_group: createAgeGroup.value,
  }),
)
const suggestedTemplatesOpen = ref(false)
function applyStandardTemplate(t) {
  // Reuse the same path as user-saved templates so the form
  // receives a consistent shape regardless of source.
  applyEventTemplate({ name: t.name, config: t.config })
  // After applying, collapse the strip so the operator's eye
  // moves down to the populated form.
  suggestedTemplatesOpen.value = false
}

async function saveAsEventTemplate() {
  templateErr.value = ''
  const name = saveTemplateName.value.trim()
  if (!name) {
    templateErr.value = t('manager.templates.name_required')
    return
  }
  const q = templateQuery.value
  if (q === null) return
  saveTemplateBusy.value = true
  try {
    // Build the config snapshot from the current form state. Event-
    // specific fields like meet_id and parent_event_id are
    // intentionally excluded, a template should be reusable across
    // meets.
    const config = {
      gender: createGender.value,
      height: createHeight.value || null,
      number_of_judges: parseInt(createJudges.value),
      total_rounds: parseInt(createRounds.value),
      event_type: createType.value,
      age_group: createAgeGroup.value || null,
      event_format: createFormat.value,
      advance_count: parseInt(createAdvanceCount.value) || 12,
      dd_limit_rounds: parseInt(createDdLimitRounds.value) || 0,
      dd_limit_value: createDdLimitValue.value
        ? parseFloat(createDdLimitValue.value)
        : null,
      round_rules: roundRulesFromSections(createRoundSections.value),
    }
    const saved = await auth.apiFetch(`/api/event-templates${q}`, {
      method: 'POST',
      body: JSON.stringify({ name, config }),
    })
    // Replace any prior entry by name (server upserts), unless the form
    // has moved to another owner's list in the meantime.
    if (eventTemplatesQuery === q) {
      eventTemplates.value = [
        saved,
        ...eventTemplates.value.filter(x => x.name !== saved.name),
      ].sort((a, b) => a.name.localeCompare(b.name))
    }
    saveTemplateOpen.value = false
    saveTemplateName.value = ''
  } catch (err) {
    templateErr.value = err.message
  } finally {
    saveTemplateBusy.value = false
  }
}

async function deleteEventTemplate(tpl) {
  // The scope the row was listed under, which is the one it lives in.
  const q = eventTemplatesQuery ?? ''
  if (!await confirmAction({
    title: t('manager.templates.delete_title', { name: tpl.name }),
    body:  t('manager.templates.delete_body'),
    confirmLabel: t('manager.templates.delete_tip'),
    confirmKind:  'danger',
  })) return
  try {
    await auth.apiFetch(`/api/event-templates/${tpl.id}${q}`, { method: 'DELETE' })
    eventTemplates.value = eventTemplates.value.filter(x => x.id !== tpl.id)
    showSuccess(t('manager.templates.deleted', { name: tpl.name }))
  } catch (err) {
    showError(t('manager.templates.delete_failed', { error: err.message }))
  }
}

// Stage-progression modal, opens when the operator clicks "Advance
// to next stage →" on a Completed prelim/semifinal row. Preview/
// topN/reserves/dive-order state and the confirm handler live in
// <AdvanceStageModal>; v-if mount re-fetches the preview per open.
// Non-null = open. The scroll lock stays here so it sits beside the
// other modal locks.
const advanceModalEvent = ref(null)
scrollLock.lockWhile(computed(() => !!advanceModalEvent.value))

// True if some other event in the visible list points at `ev` as its
// parent_event_id. Gates the row button, the modal itself re-checks
// via the server preview.
function eventHasNextStage(ev) {
  return events.value.some(other => other.parent_event_id === ev.id)
}

function openAdvanceModal(ev) {
  advanceModalEvent.value = ev
}

// Super Final modals (DWC 2026 Appendix 3): five dialogs that drive
// the H2H → Semi → Final → Rankings flow. All state and handlers
// live in src/components/manager/SuperFinalModals.vue; the template
// ref below lets the event-row buttons reach into the component's
// exposed openers. Component emits `refresh-events` after a
// successful seed so we reload the event list.
//
// Source of truth for the format: docs/2026.03.05-…-Super-
// Final…pdf Appendix 3 (committed alongside this view).
const superFinalModals = ref(null)

// Meet management: separate from event create/edit. A meet is a
// bundle of events, org admins create them here so events can be
// filed under e.g. "2026 National Open".
const meetForm = ref({
  name: '', venue: '', start_date: '', end_date: '', host: '', represent_as: '',
})
// Who a club or region admin can host a meet as, 'club:<id>' or
// 'region:<id>'. The picker only shows when there's more than one; with
// a single option the server picks it.
const hostOptions = computed(() => [
  ...auth.clubAdminOf.map(c => ({ value: `club:${c.id}`, label: c.name })),
  ...auth.regionAdminOf.map(r => ({ value: `region:${r.id}`, label: `${r.name} (${r.short_code})` })),
])
const meetFormErr = ref('')
// "Divers represent" follows the host until someone picks for themselves,
// the same default the server applies (routes/meets.js). A club admin
// with one club hosts as it even though no picker shows.
const defaultRepresent = computed(() => {
  const host = meetForm.value.host
    || (clubMode.value && hostOptions.value.length === 1 ? hostOptions.value[0].value : '')
  if (host.startsWith('club:')) return 'club'
  if (host.startsWith('region:')) return 'region'
  return 'country'
})
const meetRepresent = computed({
  get: () => meetForm.value.represent_as || defaultRepresent.value,
  set: (v) => { meetForm.value.represent_as = v },
})

// Sysadmin-only org filter for the events list. The /api/events
// endpoint returns every org's events when called with a
// sysadmin token; this filter narrows the displayed view
// without re-fetching.
const orgFilter = ref('')

// Free-text search over the events list, matches event name, venue
// name (when present), age group, and the linked meet name. Pure
// client-side since the events array is already in memory after the
// initial /api/events fetch.
const eventSearch = ref('')

// Status filter chips: null = "show all", or one of the event
// status values. Lets an operator focus on whatever lifecycle stage
// they're currently working on (live runs first, post-meet recap
// browsing second, etc).
const eventStatusFilter = ref(null)
const STATUS_CHIPS = [
  { value: null,        get label() { return uiText('All') } },
  { value: 'Upcoming',  get label() { return uiText('Upcoming') } },
  { value: 'Live',      get label() { return uiText('Live') } },
  { value: 'Completed', get label() { return uiText('Completed') } },
]
function statusChipCount(value) {
  // Count is org-aware so the sysadmin's All-orgs view doesn't
  // misreport when an org filter is active.
  const base = orgFilter.value
    ? events.value.filter(e => e.org_id === orgFilter.value)
    : events.value
  if (value === null) return base.length
  return base.filter(e => e.status === value).length
}

const uniqueOrgs = computed(() => {
  const map = new Map()
  for (const ev of events.value) {
    if (!ev.org_id) continue
    if (!map.has(ev.org_id)) {
      map.set(ev.org_id, {
        id: ev.org_id,
        name: ev.org_name || uiText('Unknown'),
        country_code: ev.country_code || null,
        count: 0,
      })
    }
    map.get(ev.org_id).count++
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
})
const uniqueOrgCount = computed(() => uniqueOrgs.value.length)

const filteredManagerEvents = computed(() => {
  let list = events.value
  // 1. Org filter (sysadmin only).
  if (orgFilter.value) {
    list = list.filter(ev => ev.org_id === orgFilter.value)
  }
  // 2. Status chip.
  if (eventStatusFilter.value) {
    list = list.filter(ev => ev.status === eventStatusFilter.value)
  }
  // 3. Free-text search across name + age group + venue + meet
  //    name. Substring match (case-insensitive); the input is
  //    debounced via Vue's reactivity granularity already, no
  //    explicit timer needed for an in-memory list.
  const q = eventSearch.value.trim().toLowerCase()
  if (q) {
    list = list.filter((ev) => {
      const haystack = [
        ev.name,
        ev.age_group,
        ev.venue,
        ev.meet_name,
        ev.org_name,
      ].filter(Boolean).join(' ').toLowerCase()
      return haystack.includes(q)
    })
  }
  return list
})

// =============================================================
// Master–detail rail selection. '' = All events (default),
// 'ungrouped' = standalone events (no meet_id), or a meet id.
// The right pane's contextual header + the displayedEvents list
// both key off this.
// =============================================================
const selectedMeetId = ref('')

// Events with no meet attribution, drives the rail's "Ungrouped
// events" count badge.
const ungroupedCount = computed(() =>
  events.value.filter(e => !e.meet_id).length,
)

// The selected meet object (or null for All / Ungrouped views) so
// the right-pane header can read its name / dates / venue.
const selectedMeet = computed(() =>
  meets.value.find(m => m.id === selectedMeetId.value) || null,
)

// filteredManagerEvents (search + status + org) further narrowed
// by the rail selection. The event v-for renders over THIS.
const displayedEvents = computed(() => {
  const list = filteredManagerEvents.value
  if (selectedMeetId.value === '') return list
  if (selectedMeetId.value === 'ungrouped') return list.filter(e => !e.meet_id)
  return list.filter(e => e.meet_id === selectedMeetId.value)
})

// Meets shown in the left rail. A sysadmin loads every federation's
// meets (via /api/meets); the shared org filter narrows the rail to
// one federation so it stays in lock-step with the events list.
// Everyone else only ever has their own org's meets loaded.
const railMeets = computed(() => {
  if (auth.user?.is_system_admin && orgFilter.value) {
    return meets.value.filter(m => m.org_id === orgFilter.value)
  }
  return meets.value
})

// Org-scoped raw count for the rail's "All events" row, mirroring
// the per-meet counts (which are unfiltered by status/search).
const allEventsCount = computed(() =>
  orgFilter.value
    ? events.value.filter(e => e.org_id === orgFilter.value).length
    : events.value.length,
)

// =============================================================
// Accordion layout. The page is a vertical list of collapsible
// sections: "All events", one per meet, then "Ungrouped". Only one
// expands at a time; expanding it reveals that selection's event
// list inline. `expandedMeetId` drives open/closed (null =
// everything collapsed, the default so the page opens as a clean
// meet list). toggleSection also mirrors the key into
// `selectedMeetId` so the existing selectedMeet / displayedEvents
// computeds resolve to the open section.
// =============================================================
const expandedMeetId = ref(null)
function toggleSection(key) {
  if (expandedMeetId.value === key) {
    expandedMeetId.value = null
    return
  }
  expandedMeetId.value = key
  selectedMeetId.value = key
}

// The ordered section list the accordion renders: All events
// first, every rail meet, Ungrouped last. `kind` drives the
// per-section header text + body actions.
const accordionSections = computed(() => {
  const out = [{
    key: '',
    kind: 'all',
    label: auth.user?.is_system_admin ? uiText('All events') : uiText('Your events'),
    count: allEventsCount.value,
  }]
  for (const m of railMeets.value) {
    out.push({
      key: m.id,
      kind: 'meet',
      label: m.name,
      meet: m,
      count: m.event_count,
      live: m.live_count,
      country: m.country_code,
    })
  }
  // Club admins only ever have events inside their meets.
  if (!clubMode.value) {
    out.push({
      key: 'ungrouped',
      kind: 'ungrouped',
      get label() { return uiText('Ungrouped events') },
      count: ungroupedCount.value,
    })
  }
  return out
})

// Open the New Event form, optionally preset to bundle into a
// meet. Called from the rail / detail-header "+ New event" /
// "+ Add event" buttons. Passing '' opens a standalone event.
function openCreateEvent(meetId = '') {
  // No standalone events in club mode, so start them on a meet.
  createMeetId.value = meetId || (clubMode.value ? (meets.value[0]?.id || '') : '')
  createStep.value = 0
  ensureDiveDirectory()
  ensureEventTemplates()
  showCreateModal.value = true
}

// Human-readable meet date range for the detail header subline.
// start_date / end_date are DATE columns, which the API sends as the
// server's midnight in UTC; dateOnly gets the calendar date back
// (src/lib/dateInputs.js) and it's shown as that day in any browser
// zone. Returns '' when neither bound is present.
function formatMeetDates(meet) {
  if (!meet) return ''
  const fmt = (d) => {
    const parsed = dateOnlyToLocalDate(dateOnly(d))
    if (!parsed) return ''
    return parsed.toLocaleDateString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric',
    })
  }
  const start = fmt(meet.start_date)
  const end = fmt(meet.end_date)
  if (start && end) return start === end ? start : `${start} – ${end}`
  return start || end || ''
}

// Candidate parent events for the prelim → semi → final chain.
// A 'semifinal' can only feed from a 'preliminary'; a 'final'
// can feed from either. Cross-org pairing isn't permitted.
const parentCandidates = computed(() => {
  const allowedParentFormats =
    createFormat.value === 'semifinal' ? ['preliminary']
    : createFormat.value === 'final'    ? ['preliminary', 'semifinal']
    : []
  return events.value
    .filter(ev =>
      allowedParentFormats.includes(ev.event_format) &&
      (!auth.user?.is_system_admin
        ? true   // non-sysadmin only sees own org via /api/events
        : ev.org_id === auth.user?.org_id),
    )
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
})

// Edit form
const editId = ref('')
const editName = ref('')
const editGender = ref('Female')
const editHeight = ref('')
const editJudges = ref(5)
const editType = ref('individual')
const editEntriesCloseAt = ref('')   // datetime-local string, '' = no deadline
const editEnforceSignoff = ref(false)
const editMixedHeight    = ref(false)
const editIsRehearsal    = ref(false)
// Structured age group, same shape as the Create form.
const editAgeChoice  = ref('')
const editAgeMasters = ref('')
const editAgeOther   = ref('')
const editAgeGroup   = computed(() => composeAgeGroup({
  choice:  editAgeChoice.value,
  masters: editAgeMasters.value,
  other:   editAgeOther.value,
}))
// AUDIT FIX (Strong-7): the dropdown rework (commit 5a336a7)
// auto-decomposes legacy stored values like "11 and under" / "12/13"
// / "14/15" / "16-18" into their WA Junior Group equivalents
// (junior:D / junior:C / junior:B / junior:A). When the operator
// opens such an event in the Edit modal and saves, composeAgeGroup
// would silently rewrite the column to "Junior Group D", a quiet
// data migration that could break any downstream report filtering
// on the legacy text. So we capture the original column value when
// the modal opens, and show a warning if the composed value differs
// so the operator knows the format's about to change and can opt to
// keep the legacy string instead.
const editAgeOriginal = ref('')   // the events.age_group as stored on open
const editAgeKeepLegacy = ref(false)  // operator opts to preserve legacy string
const editAgeWasLegacy = computed(() =>
  ['11 and under', '12/13', '14/15', '16-18'].includes(editAgeOriginal.value),
)
const editAgeWouldRewrite = computed(() =>
  editAgeWasLegacy.value
  && !editAgeKeepLegacy.value
  && editAgeGroup.value !== editAgeOriginal.value,
)
// Migration 039: prescribed round dives mirrored into the Edit
// modal. Same shape as createRoundDives, each entry is
// { dive_id|null, height|null, _label, _meta }.
const editRoundDives    = ref([])
// Migration 038: round structure (sections). Edit modal previously
// couldn't touch round_rules at all, fixed that here.
const editRoundSections = ref([])
const editSectionsRoundsTotal = computed(() => roundSectionsTotal(editRoundSections.value))
// Team enrolment modal, opens when "Teams" is clicked on a
// team-event row. Lists + busy state live in <TeamsEnrolmentModal>;
// v-if mount re-fetches per open. Non-null = open.
const teamsModalEvent = ref(null)

// Participating-orgs modal: opens when "Federations" is clicked on
// any event row by an org admin. Lists OTHER federations whose
// divers can self-enter the event. All list/invite state lives in
// <ParticipatingOrgsModal>; v-if mount re-fetches per open. Non-null
// = open. Component emits `count-changed` so the row's International
// chip stays in sync (see bumpParticipatingCount).
const partOrgsModalEvent = ref(null)

// Roster import modal, opened from the per-event "Import Roster"
// button. All CSV / preview / import state and handlers live in
// <RosterImportModal>; v-if mount means every open starts from a
// blank CSV. Non-null = open.
const rosterModalEvent = ref(null)

function openRosterImport(ev) {
  rosterModalEvent.value = ev
}

const HEIGHT_LABELS = {
  // 0m is the poolside / pool-deck progression: sit-dives, kneel-
  // dives, standing falls. Surfaces in the same height select the
  // 1m..10m boards use so a coach can run a beginner session in
  // DivingHQ without faking a 1m event.
  '0m': uiText('Poolside (0m)'),
  '1m': '1m Springboard',
  '3m': '3m Springboard',
  '5m': '5m Platform',
  '7.5m': '7.5m Platform',
  '10m': '10m Platform',
}

// meetsLoading: on mount loadMeets runs alongside this. In club mode we
// wait for it so narrowEvents reuses that meet list; without the wait
// meets.value was still [] and narrowEvents fetched the very same
// /api/orgs/:id/meets a second time. The later refreshes (after a save,
// an advance, a delete) call this with no argument and meets already
// loaded.
async function loadEvents(meetsLoading = null) {
  try {
    const list = await auth.apiFetch('/api/events')
    if (meetsLoading && clubMode.value) await meetsLoading
    events.value = await narrowEvents(list, meets.value)
  } catch (err) {
    formErr.value = err.message
  }
}

async function loadMeets() {
  // Sysadmins manage every federation, so they load all meets across
  // orgs; everyone else is scoped to their own org's meets.
  const url = auth.user?.is_system_admin
    ? '/api/meets'
    : auth.user?.org_id
      ? `/api/orgs/${auth.user.org_id}/meets`
      : null
  if (!url) return
  try {
    const body = await auth.apiFetch(url)
    const list = Array.isArray(body) ? body : []
    meets.value = clubMode.value ? list.filter(isMyClubMeet) : list
  } catch {
    meets.value = []
  }
}

async function createMeet() {
  meetFormErr.value = ''
  if (!meetForm.value.name.trim()) {
    meetFormErr.value = uiText('Meet name is required')
    return
  }
  try {
    await auth.apiFetch('/api/meets', {
      method: 'POST',
      body: JSON.stringify({
        name:       meetForm.value.name.trim(),
        venue:      meetForm.value.venue.trim() || null,
        start_date: meetForm.value.start_date || null,
        end_date:   meetForm.value.end_date   || null,
        // Club / region admins host as one of theirs; the server picks
        // the only one when there's just the one.
        host_club_id: meetForm.value.host.startsWith('club:') ? meetForm.value.host.slice(5) : undefined,
        host_region_id: meetForm.value.host.startsWith('region:') ? meetForm.value.host.slice(7) : undefined,
        represent_as: meetRepresent.value,
      }),
    })
    meetForm.value = { name: '', venue: '', start_date: '', end_date: '', host: '', represent_as: '' }
    showCreateMeetModal.value = false
    await loadMeets()
  } catch (err) {
    meetFormErr.value = err.message
  }
}

// =============================================================
// Edit Meet: sponsor branding plus the meet's core fields. The
// editable form copy / save handler / sponsor-logos manager all
// live in <EditMeetModal>; this view fetches the full meet row
// first (the org meets list lacks description + sponsor fields) and
// only opens the dialog once that succeeds. Non-null = open:
// { id, form }.
// =============================================================
const editingMeet = ref(null)
scrollLock.lockWhile(computed(() => !!editingMeet.value))

// Meet readiness report: fetch/CSV-export state and handlers live
// in <MeetReadinessModal>; v-if mount re-fetches per open. Non-null
// = open. The scroll lock stays here so it sits beside the other
// modal locks.
const readinessMeet = ref(null)
scrollLock.lockWhile(computed(() => !!readinessMeet.value))

async function openEditMeet(meet) {
  // Pull the full meet row so we have the description + sponsor
  // fields that the org meets list doesn't include.
  try {
    const body = await auth.apiFetch(`/api/meets/${meet.id}`)
    const m = body.meet
    editingMeet.value = {
      id: meet.id,
      form: {
        name:             m.name || '',
        venue:            m.venue || '',
        // DATE columns come over as the server's midnight in UTC, so the
        // first ten characters are the day before on a server east of
        // UTC, and saving the form moved the meet back a day each time.
        start_date:       dateOnly(m.start_date),
        end_date:         dateOnly(m.end_date),
        description:      m.description || '',
        sponsor_name:     m.sponsor_name || '',
        sponsor_link_url: m.sponsor_link_url || '',
        represent_as:     m.represent_as || 'country',
      },
    }
  } catch (err) {
    showError(uiText('Failed to load meet: {0}', err.message || err))
  }
}

async function deleteMeet(meet) {
  if (!await confirmAction({
    title: uiText('Delete meet "{0}"?', meet.name),
    body: Number(meet.event_count) === 1
      ? uiText('The meet bundle is removed but its event stays intact.')
      : uiText('The meet bundle is removed but its {0} events stay intact.', meet.event_count),
    consequences: [
      (meet.event_count === 1 ? uiText('{0} event will become standalone (no meet attribution)', meet.event_count) : uiText('{0} events will become standalone (no meet attribution)', meet.event_count)),
      uiText('Public meet landing page (/meet/…) becomes 404'),
      uiText('Existing scores, audit log, and recap PDFs are unaffected'),
    ],
    confirmLabel: uiText('Delete meet'),
    confirmKind:  'danger',
  })) return
  try {
    await auth.apiFetch(`/api/meets/${meet.id}`, { method: 'DELETE' })
    await Promise.all([loadMeets(), loadEvents()])
    showSuccess(uiText('Deleted meet "{0}"', meet.name))
  } catch (err) {
    showError(uiText('Failed to delete meet: {0}', err.message))
  }
}

function openMeetReadinessReport(meet) {
  readinessMeet.value = meet
}

async function createEvent() {
  formErr.value = ''
  // Name is required, validated here (not via the native attribute)
  // so a field hidden in another wizard step can't trap submit
  // focus. We jump the wizard to the step holding each invalid field
  // so the operator actually sees it.
  if (!createName.value.trim()) {
    formErr.value = uiText('Give the event a name')
    createStep.value = 0
    return
  }
  // Synchro panels must have a defined exec/sync grouping.
  if (createType.value === 'synchro_pair' && ![7, 9, 11].includes(parseInt(createJudges.value))) {
    formErr.value = uiText('Synchronised pair events require 7, 9 or 11 judges')
    createStep.value = 0
    return
  }
  if (!createRoundDives.value.length) {
    formErr.value = uiText('Add at least one dive (or free slot) so the event has rounds')
    createStep.value = 1
    return
  }
  // The server only lets a club admin create events inside their own
  // club's meets. Say so here rather than surface a bare 403.
  if (clubMode.value && !createMeetId.value) {
    formErr.value = meets.value.length
      ? t('manager.club_mode.pick_meet')
      : t('manager.club_mode.create_meet_first')
    createStep.value = 0
    return
  }
  try {
    await auth.apiFetch('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        name: createName.value,
        gender: createGender.value,
        // Mixed-board events leave the height column NULL. Server
        // does the same coercion server-side, but clearing it here
        // too (kinda belt-and-braces) means the dive picker that
        // reads form state during validation doesn't see a stale
        // height pinned in.
        height: createMixedHeight.value ? null : (createHeight.value || null),
        number_of_judges: parseInt(createJudges.value),
        // total_rounds is now derived server-side from round_dives
        // length. We send it anyway so legacy code paths (no slots)
        // still work, the server prefers round_dives when both are
        // present.
        total_rounds: createRoundDives.value.length,
        round_dives: roundDivesPayload(createRoundDives.value),
        event_type: createType.value,
        meet_id: createMeetId.value || null,
        age_group: createAgeGroup.value || null,
        // datetime-local is a zone-less wall clock and the server would
        // read it in the database's zone, so send the instant the manager
        // meant (src/lib/dateInputs.js).
        scheduled_at: localInputToIso(createScheduledAt.value),
        entries_close_at: localInputToIso(createEntriesCloseAt.value),
        event_format: createFormat.value,
        // Parent link matters for downstream stages: semifinals
        // always feed from a preliminary, finals may feed from
        // either (or none, when standalone).
        parent_event_id: createFormat.value !== 'preliminary' && createParentEventId.value
          ? createParentEventId.value
          : null,
        advance_count: parseInt(createAdvanceCount.value) || 12,
        dd_limit_rounds: parseInt(createDdLimitRounds.value) || 0,
        dd_limit_value: createDdLimitValue.value
          ? parseFloat(createDdLimitValue.value)
          : null,
        round_rules: roundRulesFromSections(createRoundSections.value),
        enforce_referee_signoff: createEnforceSignoff.value,
        is_mixed_height:         createMixedHeight.value,
        is_rehearsal:            createIsRehearsal.value,
      }),
    })
    createName.value = ''
    createGender.value = 'Female'
    createHeight.value = ''
    createJudges.value = 5
    createRoundDives.value = []
    createType.value = 'individual'
    createMeetId.value = ''
    createAgeChoice.value  = ''
    createAgeMasters.value = ''
    createAgeOther.value   = ''
    createScheduledAt.value = ''
    createEntriesCloseAt.value = ''
    createFormat.value = 'final'
    createParentEventId.value = ''
    createAdvanceCount.value = 12
    createDdLimitRounds.value = 0
    createDdLimitValue.value = ''
    createRoundSections.value = []
    createEnforceSignoff.value = false
    createMixedHeight.value = false
    createIsRehearsal.value = false
    showCreateModal.value = false
    await Promise.all([loadEvents(), loadMeets()])
  } catch (err) {
    formErr.value = err.message
  }
}

async function openEdit(ev) {
  ensureDiveDirectory()
  editId.value = ev.id
  editName.value = ev.name
  editGender.value = ev.gender
  editHeight.value = ev.height || ''
  editJudges.value = ev.number_of_judges
  editType.value = ev.event_type || 'individual'
  editEnforceSignoff.value = !!ev.enforce_referee_signoff
  editMixedHeight.value    = !!ev.is_mixed_height
  editIsRehearsal.value    = !!ev.is_rehearsal
  // Decompose stored age_group into the structured dropdown.
  // Capture the ORIGINAL stored value so a legacy-format event
  // can show a warning + opt-out before its column gets rewritten
  // (see editAgeWouldRewrite computed above).
  editAgeOriginal.value = ev.age_group || ''
  editAgeKeepLegacy.value = false
  const ageParts = decomposeAgeGroup(ev.age_group)
  editAgeChoice.value  = ageParts.choice
  editAgeMasters.value = ageParts.masters
  editAgeOther.value   = ageParts.other
  // entries_close_at comes back as an ISO instant. <input
  // type="datetime-local"> wants 'YYYY-MM-DDTHH:mm' in local time, and
  // saveEdit turns it back into the same instant.
  editEntriesCloseAt.value = isoToLocalInput(ev.entries_close_at)
  editErr.value = ''
  // Hydrate round_rules sections from the event row.
  editRoundSections.value = sectionsFromRoundRules(ev.round_rules)
  // Hydrate prescribed round_dives. The event row's `total_rounds`
  // is the source of truth for slot count when no rows exist; we
  // fetch the enriched array from the dedicated endpoint so each
  // pre-filled row carries its dive metadata for the picker label.
  editRoundDives.value = []
  try {
    const rd = await auth.apiFetch(`/api/events/${ev.id}/round-dives`)
    if (Array.isArray(rd) && rd.length) {
      editRoundDives.value = rd.map((row) => ({
        dive_id: row.dive_id || null,
        height:  row.height  ?? null,
        _label:  row.dive_id
          ? `${row.dive_code}${row.position || ''} · DD ${row.dd}`
          : '',
        _meta:   row.dive_id ? {
          dive_code: row.dive_code,
          position:  row.position,
          dd:        row.dd,
          height:    Number(row.dive_height ?? row.height ?? 0),
          description: row.description,
        } : null,
      }))
    } else {
      // No prescribed rows yet, so synthesise free slots matching
      // the event's stored total_rounds, otherwise the editor's
      // empty.
      editRoundDives.value = blankRoundSlots(ev.total_rounds)
    }
  } catch {
    editRoundDives.value = blankRoundSlots(ev.total_rounds)
  }
  showEditModal.value = true
}

async function saveEdit() {
  editErr.value = ''
  if (editType.value === 'synchro_pair' && ![7, 9, 11].includes(parseInt(editJudges.value))) {
    editErr.value = uiText('Synchronised pair events require 7, 9 or 11 judges')
    return
  }
  try {
    await auth.apiFetch(`/api/events/${editId.value}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: editName.value,
        gender: editGender.value,
        height: editMixedHeight.value ? null : (editHeight.value || null),
        number_of_judges: parseInt(editJudges.value),
        total_rounds: editRoundDives.value.length || null,
        event_type: editType.value,
        // When the original column was a legacy numeric string
        // (e.g. "11 and under") AND the operator chose Keep
        // legacy text in the warning, send the original string
        // verbatim so the save is a true no-op on the column.
        age_group:
          editAgeKeepLegacy.value && editAgeWasLegacy.value
            ? editAgeOriginal.value
            : (editAgeGroup.value || null),
        // Send '' as null so the server clears the deadline, an ISO
        // string sets it. Server treats undefined (absent key) as
        // "leave untouched", but we always send the field because
        // the user might have just blanked it. The value is converted
        // to an instant first: sent raw, the server read the wall clock
        // in its own zone and a no-op save moved the deadline.
        entries_close_at: localInputToIso(editEntriesCloseAt.value),
        enforce_referee_signoff: editEnforceSignoff.value,
        is_mixed_height:         editMixedHeight.value,
        is_rehearsal:            editIsRehearsal.value,
        // Migration 038/039: round_rules + round_dives are
        // editable here too. round_dives = [] clears all
        // prescriptions; non-empty replaces them atomically.
        round_rules: roundRulesFromSections(editRoundSections.value),
        round_dives: roundDivesPayload(editRoundDives.value),
      }),
    })
    showEditModal.value = false
    await loadEvents()
  } catch (err) {
    editErr.value = err.message
  }
}

async function deleteEvent(id) {
  const ev = events.value.find(e => e.id === id)
  if (!await confirmAction({
    title: uiText('Delete "{0}"?', ev?.name || uiText('this event')),
    get body() { return uiText('Removes the event entirely — roster, dive lists and scores.') },
    // Records aren't recomputed on delete (the FK just nulls event_id),
    // so don't promise it. See the Records section of the admin guide.
    consequences: [
      uiText('All dives, scores, and the audit log for this event are deleted'),
      uiText('Records set at this event stay with their holders, without the link back to the event'),
      uiText('This is not undoable'),
    ],
    confirmLabel: uiText('Delete event'),
    confirmKind:  'danger',
  })) return
  try {
    await auth.apiFetch(`/api/events/${id}`, { method: 'DELETE' })
    await loadEvents()
    showSuccess(uiText('Deleted "{0}"', ev?.name || 'event'))
  } catch (err) {
    showError(err.message)
  }
}

// ---- Team enrolment ----------------------------------------

function openTeamsModal(ev) {
  teamsModalEvent.value = ev
}

// ---- Participating orgs (international event support) ------
function openPartOrgsModal(ev) {
  partOrgsModalEvent.value = ev
}

// Patch the participating_orgs_count on a single event row in
// `events.value` so the International (N) chip stays in sync after
// add/remove without a full loadEvents() refetch.
function bumpParticipatingCount(eventId, newCount) {
  const row = events.value.find(e => e.id === eventId)
  if (row) row.participating_orgs_count = newCount
}

// Visiting org self-withdraws from a foreign-hosted event. Used in
// the per-event overflow menu when the event's host org isn't the
// caller's own. Different from removePartOrg above (which the HOST
// uses to evict a federation), this is the guest's exit door.
async function selfWithdrawFromEvent(ev) {
  if (!await confirmAction({
    title: uiText('Withdraw your federation from "{0}"?', ev.name),
    get body() { return uiText('Existing dive list entries from your divers stay intact — only NEW entries are blocked. The host federation will be notified.') },
    consequences: [
      uiText('Your divers already entered keep their entries'),
      uiText('{0} sees a notification that you withdrew', ev.org_name || uiText('The host')),
      uiText('You can re-join only if the host invites you again'),
    ],
    confirmLabel: uiText('Withdraw'),
    confirmKind: 'danger',
  })) return
  try {
    await auth.apiFetch(`/api/events/${ev.id}/participating-orgs/${auth.user.org_id}`, {
      method: 'DELETE',
    })
    showSuccess(uiText('Withdrew from {0}', ev.name))
    // Refresh the events list so the withdrawn event no longer
    // shows up in the manager.
    await loadEvents()
  } catch (err) {
    showError(err.message)
  }
}

// Per-event ⋯ overflow menu: Edit / Audit Log / Import Roster /
// Delete all moved here so the row's primary affordance (status-
// aware: Open Control Room / View Results) is the dominant button
// rather than fighting four equal-weight siblings. Only one menu is
// open at a time, identified by the event id; null means closed.
const overflowOpenEventId = ref(null)
function toggleOverflow(id) {
  overflowOpenEventId.value = overflowOpenEventId.value === id ? null : id
}
function onOutsideClick(e) {
  if (!e.target.closest?.('.dropdown-host')) overflowOpenEventId.value = null
}

onMounted(async () => {
  // Capture-phase mousedown closes the overflow menu when the user
  // clicks anywhere outside its wrapper. Capture phase matters here
  // so the row's own ⋯ trigger still fires its toggle before this
  // listener runs. Added before the loads so leaving mid-load can't
  // leave it behind (onUnmounted would already have run).
  window.addEventListener('mousedown', onOutsideClick, true)
  const meetsLoading = loadMeets()
  await Promise.all([loadEvents(meetsLoading), meetsLoading])
})
onUnmounted(() => {
  window.removeEventListener('mousedown', onOutsideClick, true)
})
</script>

<template>
  <div class="main">
    <!-- Create form (modal). The whole card is gated on
         showCreateModal so the inline page can use the full
         width for the events list. -->
    <div v-if="showCreateModal" class="mgr-form-page">
    <div class="mgr-form-card modal-create-event">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;margin-bottom:1rem;flex-wrap:wrap">
        <h2 style="font-size:22px">{{ $t('manager.modals.new_event_title') }}</h2>
        <div style="display:flex;gap:0.5rem">
          <button v-if="templateQuery !== null"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="saveTemplateOpen = !saveTemplateOpen">
            {{ saveTemplateOpen ? $t('manager.modals.save_template_cancel') : $t('manager.modals.save_template_btn') }}
          </button>
          <button type="button" class="btn btn-ghost btn-sm" @click="showCreateModal = false">{{ $t('manager.modals.cancel_x') }}</button>
        </div>
      </div>

      <!-- Template strip: apply a saved configuration with one click.
           Each belongs to one org, club or region (templateScope);
           saving upserts by name within it. -->
      <div v-if="templateQuery !== null && (eventTemplates.length || saveTemplateOpen)"
           class="event-templates" data-testid="event-templates">
        <div v-if="templateOwnerLabel" class="event-templates-owner">{{ templateOwnerLabel }}</div>
        <div v-if="eventTemplates.length" class="event-templates-list">
          <div v-for="t in eventTemplates" :key="t.id" class="event-template-row">
            <button type="button" class="event-template-apply" @click="applyEventTemplate(t)">
              <span class="event-template-name">{{ t.name }}</span>
              <span class="event-template-config">
                {{ t.config?.event_type || $msg('individual') }}{{ t.config?.height ? ' · ' + t.config.height : '' }}{{ t.config?.gender ? ' · ' + t.config.gender : '' }}{{ t.config?.age_group ? ' · ' + t.config.age_group : '' }}
              </span>
            </button>
            <button type="button" class="btn btn-ghost btn-sm event-template-del"
                    :aria-label="$t('manager.templates.delete_tip')"
                    @click="deleteEventTemplate(t)" v-tip="$t('manager.templates.delete_tip')">✕</button>
          </div>
        </div>

        <div v-if="saveTemplateOpen" class="event-template-save">
          <input class="input"
                 type="text"
                 v-model="saveTemplateName"
                 :placeholder="$t('manager.templates.name_placeholder')"
                 :aria-label="$t('manager.templates.name_placeholder')"
                 @keyup.enter="saveAsEventTemplate">
          <button type="button" class="btn btn-primary btn-sm"
                  :disabled="saveTemplateBusy"
                  @click="saveAsEventTemplate">
            {{ saveTemplateBusy ? $t('common.saving') : $t('common.save') }}
          </button>
        </div>
        <div v-if="templateErr" class="msg msg-error" style="margin-top:0.5rem">{{ templateErr }}</div>
      </div>

      <!-- World Aquatics / federation-standard templates. Filtered live
           by the operator's current Gender + Age Group, and collapsed
           by default so the strip doesn't dominate the top of the
           modal. Click to expand. -->
      <div v-if="suggestedStandardTemplates.length"
           :class="['std-templates', suggestedTemplatesOpen ? 'open' : 'closed']">
        <button type="button" class="std-templates-toggle"
                @click="suggestedTemplatesOpen = !suggestedTemplatesOpen">
          <span class="std-templates-icon">🎯</span>
          <span class="std-templates-summary">
            {{ suggestedStandardTemplates.length }} {{ suggestedStandardTemplates.length === 1 ? $msg('suggested template') : $msg('suggested templates') }}
            <span class="std-templates-context">
              {{ $msg('for') }} {{ $msg(createGender) }}{{ createAgeGroup ? ' · ' + $msg(createAgeGroup) : '' }}
            </span>
          </span>
          <span class="std-templates-chevron" aria-hidden="true">{{ suggestedTemplatesOpen ? '▴' : '▾' }}</span>
        </button>
        <div v-if="suggestedTemplatesOpen" class="std-templates-list">
          <button v-for="t in suggestedStandardTemplates" :key="t.name"
                  type="button"
                  class="std-template"
                  v-tip="t.description"
                  @click="applyStandardTemplate(t)">
            <span class="event-template-name">{{ t.name }}</span>
            <span class="event-template-config">{{ t.description }}</span>
          </button>
        </div>
      </div>

      <form @submit.prevent="createEvent" class="form-stack">
        <!-- Wizard progress: click a pip to jump; steps are v-show so every
             field stays mounted for the single createEvent submit. -->
        <ol class="wizard-steps" :aria-label="$msg('Create event progress')">
          <li v-for="(label, i) in CREATE_STEPS" :key="label"
              :class="['wizard-pip', { 'is-current': createStep === i, 'is-done': createStep > i }]">
            <button type="button" class="wizard-pip-btn"
                    :aria-current="createStep === i ? 'step' : undefined"
                    @click="createStep = i">
              <span class="wizard-pip-num">{{ i + 1 }}</span>
              <span class="wizard-pip-label">{{ label }}</span>
            </button>
          </li>
        </ol>

        <!-- Step 1: Details -->
        <div v-show="createStep === 0" class="wizard-step">
        <!-- Add to meet: surfaced at the very top so the operator decides
             bundling before filling out the detailed fields. Preset by
             the "+ Add event" button when the form is opened from a
             selected meet. -->
        <div class="field">
          <label class="label">{{ $msg('Add to meet') }}</label>
          <select class="select" v-model="createMeetId">
            <option v-if="!clubMode" value="">{{ $msg('Standalone (no meet)') }}</option>
            <option v-for="m in meets" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select>
          <p class="hint">
            {{ $msg('Bundle this event into a multi-event meet, or leave standalone for a one-off.') }}
          </p>
        </div>
        <div class="field">
          <label class="label">{{ $msg('Event Name') }}</label>
          <input class="input" v-model="createName" :placeholder="$msg('e.g. Womens 10m Platform')">
        </div>
        <div class="field">
          <label class="label">{{ $msg('Event Type') }}</label>
          <select class="select" v-model="createType">
            <option value="individual">{{ $msg('Individual') }}</option>
            <option value="synchro_pair">{{ $msg('Synchronised Pair') }}</option>
            <option value="team">{{ $msg('Team (World Aquatics)') }}</option>
          </select>
          <p v-if="createType === 'synchro_pair'" class="hint">
            {{ $msg('Synchro: positions 1–2 (or 1–3) score Diver A\'s execution, 3–4 (or 4–6) score Diver B\'s execution, the rest score synchronisation. World Aquatics requires a 9- or 11-judge panel.') }}
          </p>
        </div>
        <div class="field">
          <label class="label">{{ $msg('Gender Category') }}</label>
          <select class="select" v-model="createGender">
            <option value="Female">{{ $msg('Female') }}</option>
            <option value="Male">{{ $msg('Male') }}</option>
            <option value="Mixed">{{ $msg('Mixed') }}</option>
          </select>
        </div>

        <!-- Age Group / Division. Structured dropdown, option labels
             show the WA Group letter alongside its age range so the
             operator picks once and the mapping is visible (per
             Article 13.2 / 13.3 / national-federation convention for
             Group D). Plus Masters / Open / Other for non-junior
             events. Composed string lands in events.age_group on
             submit. -->
        <div class="field age-group-field">
          <label class="label">{{ $msg('Age Group / Division') }}</label>
          <select class="select age-category" v-model="createAgeChoice">
            <option value="">{{ $msg('— Un-bracketed —') }}</option>
            <optgroup :label="$msg('Age Group (WA Article 13)')">
              <option value="junior:D">{{ $msg('Group D — 11 and under') }}</option>
              <option value="junior:C">{{ $msg('Group C — 12/13') }}</option>
              <option value="junior:B">{{ $msg('Group B — 14/15') }}</option>
              <option value="junior:A">{{ $msg('Group A — 16-18') }}</option>
              <option value="age:masters">{{ $msg('Masters (specify range)') }}</option>
            </optgroup>
            <option value="open">{{ $msg('Open') }}</option>
            <option value="other">{{ $msg('Other (custom)') }}</option>
          </select>

          <!-- Sub-inputs only appear when Masters / Other is picked. -->
          <input v-if="createAgeChoice === 'age:masters'"
                 class="input" v-model="createAgeMasters"
                 :placeholder="$msg('Masters range — e.g. &quot;30-34&quot;, &quot;M40+&quot;, &quot;70+&quot;')"
                 style="margin-top:0.5rem">
          <input v-if="createAgeChoice === 'other'" class="input"
                 v-model="createAgeOther"
                 :placeholder="$msg('e.g. &quot;Para Class S1&quot;, &quot;Ex-Pat Open&quot;')"
                 style="margin-top:0.5rem">

          <p class="hint" v-if="createAgeGroup" style="margin-top:0.4rem">
            {{ $msg('Stored as') }} <strong>{{ $msg(createAgeGroup) }}</strong>.
          </p>
        </div>

        <div class="field">
          <label class="label">{{ $msg('Board / Platform Height') }}</label>
          <select class="select" v-model="createHeight"
                  :disabled="createMixedHeight">
            <option value="">{{ $msg('— Select Height —') }}</option>
            <option value="0m">{{ $msg('Poolside (0m)') }}</option>
            <option value="1m">{{ $msg('1m Springboard') }}</option>
            <option value="3m">{{ $msg('3m Springboard') }}</option>
            <option value="5m">{{ $msg('5m Platform') }}</option>
            <option value="7.5m">{{ $msg('7.5m Platform') }}</option>
            <option value="10m">{{ $msg('10m Platform') }}</option>
          </select>
          <label class="checkbox-row">
            <input type="checkbox" v-model="createMixedHeight">
            {{ $msg('Mixed-board event') }}
            <button type="button" class="help-pill"
                    @click.prevent="showMixedHeightHelp = !showMixedHeightHelp"
                    v-tip="$msg('What is this?')">?</button>
          </label>
          <div v-if="showMixedHeightHelp" class="help-popover">
            {{ $msg('Use this for events that span more than one board — e.g. an &quot;Open Mixed&quot; exhibition with 1m + 3m + 5m + 10m dives. The height field above is ignored and divers can pick any height on each of their dives.') }}
          </div>
        </div>
        <div class="field">
          <label class="label">{{ $msg('Judge Panel Size') }}</label>
          <select class="select" v-model="createJudges">
            <option v-if="createType !== 'synchro_pair'" value="3">{{ $msg('3 Judges') }}</option>
            <option v-if="createType !== 'synchro_pair'" value="5">{{ $msg('5 Judges') }}</option>
            <option value="7">{{ $msg('7 Judges') }}</option>
            <option value="9">{{ $msg('9 Judges') }}</option>
            <option value="11">{{ $msg('11 Judges') }}</option>
          </select>
        </div>
        </div>

        <!-- Step 2: Rounds -->
        <div v-show="createStep === 1" class="wizard-step">
        <!-- Round dives (migration 039). Each row is one round in the
             event. Pinning a dive to a row makes it a "prescribed"
             dive, the diver must submit exactly that dive in that
             round. Leaving the dive blank lets the diver pick freely.
             Count of rows == total_rounds. The editor (rows, dive-
             picker, per-slot height) lives in <RoundDivesEditor>;
             new-dive requests bubble back up so the shared Create-Dive
             sub-modal stays here. -->
        <RoundDivesEditor
          ref="createRoundDivesEditor"
          v-model="createRoundDives"
          :height="createHeight"
          :mixed-height="createMixedHeight"
          :dive-directory="diveDirectory"
          @request-new-dive="onRequestNewDive('create', $event)"
        />

        </div>

        <!-- Step 3: Structure -->
        <div v-show="createStep === 2" class="wizard-step">
        <!-- Round structure (migration 038). Sections of rounds
             with their own DD-sum cap and min-distinct-groups
             rule. Lives directly under the Round dives editor so
             the operator's flow is: pick the rounds, then group
             them. -->
        <div class="field rr-editor">
          <label class="label" style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem">
            <span>{{ $msg('Round structure (optional)') }}</span>
            <span v-if="createRoundSections.length" class="rr-total"
                  :class="{ 'rr-total-mismatch': sectionsRoundsTotal !== parseInt(createRounds) }">
              {{ sectionsRoundsTotal }} / {{ createRounds }} {{ $msg('rounds') }}
            </span>
          </label>
          <p class="hint" v-if="!createRoundSections.length" style="margin-bottom:0.5rem">
            {{ $msg('For events that need per-section dive rules — e.g. &quot;4 dives @ 7.6 from 4 different groups, then 4 dives unlimited from 4 groups&quot;. Add a section below; otherwise the flat DD Limit further down applies.') }}
          </p>

          <div v-for="(s, i) in createRoundSections" :key="i" class="rr-section">
            <div class="rr-section-row">
              <input class="input rr-label" type="text" v-model="s.label" :placeholder="$msg('Section name (e.g. Voluntary)')">
              <button type="button" class="btn btn-ghost btn-sm rr-remove"
                      @click="removeRoundSection(createRoundSections, i)" v-tip="$msg('Remove section')">✕</button>
            </div>
            <div class="rr-section-row">
              <label class="rr-cell">
                <span class="rr-cell-label">{{ $msg('Rounds') }}</span>
                <input class="input" type="number" min="1" max="12" v-model="s.rounds">
              </label>
              <label class="rr-cell">
                <span class="rr-cell-label">{{ $msg('DD limit (sum)') }}</span>
                <input class="input" type="number" min="0" max="50" step="0.1"
                       v-model="s.dd_limit"
                       :placeholder="$msg('Unlimited')">
              </label>
              <label class="rr-cell">
                <span class="rr-cell-label">{{ $msg('Min different groups') }}</span>
                <input class="input" type="number" min="1" max="6"
                       v-model="s.min_distinct_groups"
                       placeholder="—">
              </label>
            </div>
            <p class="hint" style="margin-top:0.4rem; margin-bottom:0">
              <span v-if="s.min_distinct_groups">
                {{ s.rounds || '?' }} {{ parseInt(s.rounds) === 1 ? $msg('dive') : $msg('dives') }} {{ $msg('drawn from at least') }}
                <strong>{{ s.min_distinct_groups }}</strong> {{ parseInt(s.min_distinct_groups) === 1 ? $msg('different group') : $msg('different groups') }}
                {{ $msg('(forward / back / reverse / inward / twist / armstand).') }}
              </span>
              <span v-else style="opacity:0.65">
                {{ $msg('Leave &quot;Min different groups&quot; blank for no group constraint.') }}
              </span>
            </p>
          </div>

          <div class="rr-actions">
            <button type="button" class="btn btn-ghost btn-sm" @click="addRoundSection(createRoundSections)">
              {{ $msg('+ Add section') }}
            </button>
          </div>
          <p class="hint hint-warn"
             v-if="createRoundSections.length && sectionsRoundsTotal !== parseInt(createRounds)">
            {{ $msg('Section round counts (') }}{{ sectionsRoundsTotal }}{{ $msg(') don\'t match total_rounds (') }}{{ createRounds }}{{ $msg('). Adjust the rounds-per-section above or change Total Rounds.') }}
          </p>
        </div>

        </div>

        <!-- Step 4: Schedule & rules -->
        <div v-show="createStep === 3" class="wizard-step">
        <!-- Scheduled start. Powers the meet schedule view,
             notifications, and (later) calendar export. -->
        <div class="field">
          <label class="label">{{ $msg('Scheduled Start (optional)') }}</label>
          <input class="input" type="datetime-local" v-model="createScheduledAt">
          <p class="hint" v-if="createScheduledAt">
            {{ $msg('Notifications will fire 1 hour before this time when a competitor\'s dive list is in.') }}
          </p>
        </div>

        <!-- Entries-close deadline. When set, divers can't submit
             (or change) their dive list past this moment, even
             though the event is still 'Upcoming'. Blank = the
             event accepts entries up until status flips to 'Live'. -->
        <div class="field">
          <label class="label">{{ $msg('Entries Close (optional)') }}</label>
          <input class="input" type="datetime-local" v-model="createEntriesCloseAt">
          <p class="hint" v-if="createEntriesCloseAt">
            {{ $msg('Divers can submit until this moment. After it passes, their portal hides the event.') }}
          </p>
          <p class="hint" v-else>
            {{ $msg('Leave blank to keep entries open until the event goes Live.') }}
          </p>
        </div>

        <!-- Event format: three stages, in order: preliminary →
             semifinal → final. World Aquatics individual events use
             all three; synchro and team events typically skip the
             semi (or are standalone). Chain is operator-defined per
             event. -->
        <div class="field">
          <label class="label">{{ $msg('Event Format') }}</label>
          <select class="select" v-model="createFormat" @change="createParentEventId = ''">
            <option value="final">{{ $msg('Final (standalone or terminal stage)') }}</option>
            <option value="preliminary">{{ $msg('Preliminary (feeds a semi or final)') }}</option>
            <option value="semifinal">{{ $msg('Semi-Final (top N from prelim → final)') }}</option>
          </select>
          <p class="hint" v-if="createFormat === 'preliminary'">
            {{ $msg('Build the prelim, run it, then create a Semi-Final or Final and use &quot;Advance Top N&quot; on this row to seed the next stage.') }}
          </p>
          <p class="hint" v-else-if="createFormat === 'semifinal'">
            {{ $msg('Pick the preliminary it feeds from below. After running the semi, &quot;Advance Top N&quot; pushes the leaders into the final.') }}
          </p>
        </div>

        <!-- Parent picker. For a 'semifinal' the parent must be
             a 'preliminary'; for a 'final' it may be either.
             Listed candidates come from the user's org
             (cross-org linking is rejected). -->
        <div class="field"
             v-if="createFormat !== 'preliminary' && parentCandidates.length">
          <label class="label">
            {{ createFormat === 'semifinal' ? $msg('Feeds From Preliminary') : $msg('Feeds From (optional)') }}
          </label>
          <select class="select" v-model="createParentEventId">
            <option value="">
              — {{ createFormat === 'semifinal' ? $msg('Pick the preliminary') : $msg('Standalone final (no feeder)') }} —
            </option>
            <option v-for="ev in parentCandidates" :key="ev.id" :value="ev.id">
              {{ ev.name }} <template v-if="ev.event_format !== 'preliminary'">({{ $msg(ev.event_format) }})</template>
            </option>
          </select>
        </div>

        <!-- Advance count: only relevant on a feeder stage (preliminary
             or semifinal). World Aquatics defaults: prelim → semi = 18,
             semi → final or prelim → final = 12. -->
        <div class="field" v-if="createFormat !== 'final'">
          <label class="label">{{ $msg('Advance Top N to Next Stage') }}</label>
          <input class="input" type="number" min="1" max="50" v-model="createAdvanceCount">
          <p class="hint">
            {{ $msg('World Aquatics: prelim → semi = 18, semi → final = 12. Synchro/team meets often use smaller cuts.') }} {{ RULE_REFERENCES.withdrawalAdvancement }}.
          </p>
        </div>

        <!-- Per-round DD limit. Common in junior events: rounds 1–N
             capped to a max DD; later rounds open. Both columns
             nullable; UI clears them in tandem. Hidden once the
             operator switches to the structured "Round structure"
             editor below, since that supersedes this flat
             constraint. -->
        <div class="field" v-if="!createRoundSections.length">
          <label class="label">{{ $msg('DD Limit (optional)') }}</label>
          <div style="display:flex;gap:0.5rem">
            <input class="input" type="number" min="0" max="12" step="1"
                   v-model="createDdLimitRounds"
                   :placeholder="$msg('Rounds (0 = no limit)')" style="flex:1">
            <input class="input" type="number" min="0" max="5" step="0.1"
                   v-model="createDdLimitValue"
                   :placeholder="$msg('Max DD (e.g. 1.8)')" style="flex:1">
          </div>
          <p class="hint" v-if="parseInt(createDdLimitRounds) > 0 && createDdLimitValue">
            {{ $msg('First') }} {{ createDdLimitRounds }} {{ parseInt(createDdLimitRounds) === 1 ? $msg('round') : $msg('rounds') }} {{ $msg('capped to DD ≤') }} {{ createDdLimitValue }}.
          </p>
        </div>

        <div class="field">
          <label class="checkbox-row">
            <input type="checkbox" v-model="createEnforceSignoff">
            {{ $msg('Enforce referee sign-off') }}
            <button type="button" class="help-pill"
                    @click.prevent="showSignoffHelp = !showSignoffHelp"
                    v-tip="$msg('What is this?')">?</button>
          </label>
          <div v-if="showSignoffHelp" class="help-popover">
            <strong>{{ $msg('What this does') }}</strong>
            <p>
              {{ $msg('Locks the pre-meet workflow\'s referee sign-off step so the actual referee has to approve the dive order — either by tapping the push notification on their device, by entering their username + password on the meet controller\'s screen, or by typing a 6-digit handoff code on their own device.') }}
            </p>
            <strong>{{ $msg('What changes') }}</strong>
            <p>
              {{ $msg('The &quot;Manager attests on referee\'s behalf&quot; tab in the sign-off modal disappears, and the underlying API refuses any soft attest. The referee\'s user-id is what gets stamped on the event\'s audit trail.') }}
            </p>
            <strong>{{ $msg('When to use it') }}</strong>
            <p>
              {{ $msg('Sanctioned meets, anything with formal results that need proper attribution. For training / club nights, leave it off and the meet controller can sign off after a verbal nod.') }}
            </p>
          </div>
        </div>

        <div class="field">
          <label class="checkbox-row">
            <input type="checkbox" v-model="createIsRehearsal">
            {{ $msg('Rehearsal / dry-run event') }}
          </label>
          <p class="hint">
            {{ $msg('Uses the real Control Room workflow, but stays out of public archive, analytics, emails, and records.') }}
          </p>
        </div>

        </div>

        <!-- Step 5: Review & create -->
        <div v-show="createStep === 4" class="wizard-step">
          <div class="wizard-review">
            <h3 class="wizard-review-title">{{ $msg('Review') }}</h3>
            <dl class="wizard-review-grid">
              <div><dt>{{ $msg('Name') }}</dt><dd>{{ createName || '—' }}</dd></div>
              <div><dt>{{ $msg('Type') }}</dt><dd>{{ createType }}</dd></div>
              <div><dt>{{ $msg('Gender') }}</dt><dd>{{ $msg(createGender) }}</dd></div>
              <div v-if="createAgeGroup"><dt>{{ $msg('Age group') }}</dt><dd>{{ $msg(createAgeGroup) }}</dd></div>
              <div><dt>{{ $msg('Height') }}</dt><dd>{{ createMixedHeight ? $msg('Mixed-board') : (createHeight || '—') }}</dd></div>
              <div><dt>{{ $msg('Judges') }}</dt><dd>{{ createJudges }}</dd></div>
              <div><dt>{{ $msg('Rounds') }}</dt><dd>{{ createRoundDives.length }}</dd></div>
              <div><dt>{{ $msg('Format') }}</dt><dd>{{ createFormat }}</dd></div>
              <div v-if="createMeetId"><dt>{{ $msg('Meet') }}</dt><dd>{{ (meets.find(m => m.id === createMeetId) || {}).name || '—' }}</dd></div>
            </dl>
            <p class="hint">{{ $msg('Step back to change anything, then create the event.') }}</p>
          </div>
        </div>

        <div v-if="formErr" class="msg msg-error">{{ formErr }}</div>

        <!-- Wizard footer: Back / Next, Create on the final step. -->
        <div class="wizard-footer">
          <button type="button" class="btn btn-ghost" v-show="createStep > 0"
                  @click="createStep = createStep - 1">{{ $msg('← Back') }}</button>
          <span class="wizard-footer-spacer"></span>
          <button type="button" class="btn btn-primary" v-show="createStep < lastCreateStep"
                  @click="createStep = createStep + 1">{{ $msg('Next →') }}</button>
          <button type="submit" class="btn btn-primary-lg" v-show="createStep === lastCreateStep">{{ $t('manager.modals.new_event_submit') }}</button>
        </div>
      </form>
    </div>
    </div>
    <!-- /modal-create-event -->

    <!-- Page heading + one-line summary, matching the Judge Analysis
         header: a plain muted sub-paragraph under the title, no box.
         Hidden while a create/edit form page takes over the view. -->
    <header v-show="!formPageOpen" class="mgr-page-head">
      <h1 class="mgr-page-title">{{ $t('manager.title') }}</h1>
      <p class="mgr-page-sub">{{ $t('manager.subtitle') }}</p>
    </header>

    <!-- Accordion: a vertical list of collapsible sections (All events,
         one per meet, Ungrouped). Expanding one reveals that
         selection's event list inline. Hidden while a create/edit
         form page is open. -->
    <div class="mgr-accordion" v-show="!formPageOpen">
      <!-- Top toolbar: page-level create actions, left-aligned and
           standard button size, matching Clubs / Teams / Dive Directory
           (btn btn-primary btn-sm). Both stay visible regardless of
           which section is expanded, so creating a meet or a
           standalone event never requires opening a section first. -->
      <div class="mgr-acc-toolbar">
        <button type="button" class="btn btn-primary btn-sm"
                v-tip:bottom.fixed="$msg('Create a meet — a banner that bundles several events together')"
                @click="showCreateMeetModal = true">{{ $msg('+ New meet') }}</button>
        <button type="button" class="btn btn-primary btn-sm"
                v-tip:bottom.fixed="$msg('Create a single standalone event (one discipline / height / category)')"
                data-testid="manager-create-event" @click="openCreateEvent('')">{{ $msg('+ New event') }}</button>
      </div>

      <!-- Each section = a meet (with "All events" / "Ungrouped"
           book-ends). The header toggles the section; expanding one
           reveals that selection's event list inline and collapses
           the rest. The body is authored once below and rendered
           only for the open section (expandedMeetId === sec.key). -->
      <div v-for="sec in accordionSections" :key="sec.key || 'all'"
           :class="['mgr-acc-section', { open: expandedMeetId === sec.key }]">
        <button type="button" class="mgr-acc-header"
                :aria-expanded="expandedMeetId === sec.key"
                @click="toggleSection(sec.key)">
          <span class="mgr-acc-chevron" aria-hidden="true">▸</span>
          <span class="mgr-acc-label">{{ sec.label }}<template v-if="sec.kind === 'meet' && auth.user?.is_system_admin && sec.country"> · {{ sec.country }}</template></span>
          <span class="mgr-acc-aside">
            <span v-if="sec.kind === 'meet' && sec.live" class="mgr-rail-live">· {{ sec.live }} {{ $msg('live') }}</span>
            <span class="mgr-rail-count">{{ sec.count }}</span>
          </span>
        </button>

        <!-- Expanded body: contextual actions + search/chips + the
             event list narrowed to this selection. -->
        <section v-if="expandedMeetId === sec.key" class="mgr-acc-body">
          <header class="mgr-acc-bodyhead">
            <div class="mgr-detail-head-text">
              <!-- A meet -->
              <div v-if="sec.kind === 'meet'" class="mgr-detail-sub">
                <span v-if="formatMeetDates(sec.meet)">{{ formatMeetDates(sec.meet) }}</span>
                <span v-if="sec.meet.venue">· {{ sec.meet.venue }}</span>
                <span>· {{ sec.meet.event_count }} {{ sec.meet.event_count === 1 ? $msg('event') : $msg('events') }}</span>
              </div>
              <!-- Ungrouped -->
              <div v-else-if="sec.kind === 'ungrouped'" class="mgr-detail-sub">
                <span>{{ $msg('Standalone events not bundled into a meet.') }}</span>
              </div>
              <!-- All events: sysadmin cross-org subcount + filter -->
              <template v-else>
                <div v-if="auth.user?.is_system_admin && events.length" class="mgr-detail-sub">
                  <span>{{ events.length }} {{ $msg('across') }} {{ uniqueOrgCount }} {{ uniqueOrgCount === 1 ? $msg('org') : $msg('orgs') }}</span>
                </div>
                <div v-if="auth.user?.is_system_admin && uniqueOrgs.length > 1" class="org-filter">
                  <label class="label">{{ $msg('Filter by org') }}</label>
                  <select class="select" v-model="orgFilter">
                    <option value="">{{ $msg('All organisations (') }}{{ events.length }})</option>
                    <option v-for="o in uniqueOrgs" :key="o.id" :value="o.id">
                      {{ o.name }}{{ o.country_code ? ` (${o.country_code})` : '' }} ({{ o.count }})
                    </option>
                  </select>
                </div>
              </template>
            </div>
            <!-- Meet sections get contextual actions (+ Add event
                 bundles into THIS meet, plus edit/delete). All-events
                 and Ungrouped rely on the toolbar's "+ New event". -->
            <div v-if="sec.kind === 'meet'" class="mgr-detail-actions">
              <button type="button" class="btn btn-primary btn-sm"
                      v-tip:bottom="$msg('Create an event already bundled into this meet')"
                      @click="openCreateEvent(sec.meet.id)">{{ $msg('+ Add event') }}</button>
              <button type="button" class="btn btn-ghost btn-sm"
                      v-tip:bottom="$msg('Review every event readiness blocker in this meet')"
                      @click="openMeetReadinessReport(sec.meet)">{{ $msg('Readiness') }}</button>
              <button type="button" class="btn btn-ghost btn-sm"
                      v-tip="$t('manager.modals.edit_meet_tip')"
                      @click="openEditMeet(sec.meet)">{{ $t('manager.modals.edit_label') }}</button>
              <button type="button" class="btn btn-ghost btn-sm"
                      @click="deleteMeet(sec.meet)">{{ $t('manager.modals.delete_label') }}</button>
            </div>
          </header>

        <!-- Search + status chips: filter within the current selection.
             Always visible so any view is searchable. -->
        <div class="events-toolbar">
          <input
            class="input events-search"
            type="search"
            v-model="eventSearch"
            :placeholder="$msg('Search events…')"
            :aria-label="$msg('Search events')"
          >
          <div class="events-status-chips">
            <button
              v-for="chip in STATUS_CHIPS"
              :key="chip.label"
              type="button"
              :class="['status-chip', { active: eventStatusFilter === chip.value }]"
              @click="eventStatusFilter = chip.value"
              v-tip:bottom="$msg('Show {0} events', chip.label.toLowerCase())"
            >
              {{ chip.label }}
              <span class="status-chip-count">{{ statusChipCount(chip.value) }}</span>
            </button>
          </div>
        </div>

        <div class="events-list">
          <!-- First-visit empty state (no events at all). -->
          <div v-if="!events.length" class="empty-state-card">
            <div class="empty-state-icon">📅</div>
            <div class="empty-state-title">{{ $t('manager.empty_state_title') }}</div>
            <div class="empty-state-body">
              {{ $t('manager.empty_state_body') }}
            </div>
          </div>
          <!-- Selection has events globally but none match the
               current search/status/org filters. -->
          <div v-else-if="!displayedEvents.length && (eventSearch || eventStatusFilter || orgFilter)" class="empty">
            <span>{{ $msg('No events match the current filters.') }}</span>
            <button
              type="button"
              class="link-btn"
              @click="eventSearch = ''; eventStatusFilter = null; orgFilter = ''"
            >{{ $msg('Clear filters') }}</button>
          </div>
          <!-- Empty meet / ungrouped view (no filters active). -->
          <div v-else-if="!displayedEvents.length && selectedMeet" class="empty">
            <span>{{ $msg('No events in this meet yet.') }}</span>
            <button type="button" class="link-btn" @click="openCreateEvent(selectedMeet.id)">{{ $msg('+ Add event') }}</button>
          </div>
          <div v-else-if="!displayedEvents.length && selectedMeetId === 'ungrouped'" class="empty">
            <span>{{ $msg('No ungrouped events — every event is filed under a meet.') }}</span>
          </div>
          <div v-else-if="!displayedEvents.length" class="empty">
            <span>{{ $msg('No events to show.') }}</span>
          </div>
          <div v-for="ev in displayedEvents" :key="ev.id" class="event-item">
          <div style="flex:1;min-width:0">
            <div class="event-name">
              <StatusPill :status="ev.status" size="sm" />
              <span>{{ ev.name }}</span>
            </div>
            <div class="event-meta">
              <!-- Org badge: visible to sysadmin so they know which
                   federation each event belongs to. -->
              <span v-if="auth.user?.is_system_admin && ev.org_name" class="org-badge">
                {{ ev.org_name }}<span v-if="ev.country_code" class="org-badge-ctry">{{ ev.country_code }}</span>
              </span>
              <span v-if="ev.event_type === 'synchro_pair'" class="event-type-pill">{{ $msg('Synchro') }}</span>
              <span v-else-if="ev.event_type === 'team'" class="event-type-pill team">{{ $msg('Team') }}</span>
              <span v-if="ev.is_rehearsal"
                    class="event-type-pill rehearsal"
                    v-tip="$msg('Dry-run event: no public archive, analytics, emails, or records')">
                {{ $msg('Rehearsal') }}
              </span>
              <!-- International chip: visible when one or more other
                   federations are on the participating list. Click
                   jumps straight into the Federations modal. -->
              <button
                v-if="ev.participating_orgs_count > 0"
                type="button"
                class="event-type-pill intl-pill"
                @click.stop="openPartOrgsModal(ev)"
                v-tip="(ev.participating_orgs_count === 1 ? $msg('{0} federation invited — click to manage', ev.participating_orgs_count) : $msg('{0} federations invited — click to manage', ev.participating_orgs_count))"
              >{{ $msg('🌐 International (') }}{{ ev.participating_orgs_count }})</button>
              <!-- Format badges: distinguish prelim/semi/final at a
                   glance so an operator linking events can find the
                   right pair. -->
              <span v-if="ev.event_format === 'preliminary'" class="event-type-pill prelim">{{ $msg('Prelim') }}</span>
              <span v-else-if="ev.event_format === 'semifinal'" class="event-type-pill semi-pill">{{ $msg('Semi-Final') }}</span>
              <span v-else-if="ev.parent_event_id" class="event-type-pill final-pill">{{ $msg('Final') }}</span>
              <span v-if="ev.age_group" class="event-type-pill age">{{ $msg(ev.age_group) }}</span>
              <span>{{ $msg(ev.gender) }}</span><span>·</span>
              <span>{{ ev.number_of_judges }} {{ $msg('Judges') }}</span><span>·</span>
              <span>{{ ev.total_rounds }} {{ $msg('Rounds') }}</span>
              <template v-if="ev.height">
                <span>·</span><span>{{ HEIGHT_LABELS[ev.height] || ev.height }}</span>
              </template>
              <template v-if="ev.scheduled_at">
                <span>·</span><span>{{ new Date(ev.scheduled_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}</span>
              </template>
              <template v-if="ev.entries_close_at">
                <span>·</span>
                <span v-tip="$msg('Entries close at {0}', new Date(ev.entries_close_at).toLocaleString())"
                      :style="{ color: new Date(ev.entries_close_at) <= new Date() ? 'var(--text-3)' : 'var(--cyan)' }">
                  {{ new Date(ev.entries_close_at) <= new Date() ? $msg('entries closed') : $msg('entries close ') + new Date(ev.entries_close_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}
                </span>
              </template>
            </div>
          </div>
          <!-- Actions: restructured into:
                 [optional secondaries] [primary action] [⋯]
               so the operator sees ONE dominant call-to-action per
               event. Primary is status-aware:
                 Upcoming  → "Open Control Room →"  (drive pre-meet workflow)
                 Live      → "LIVE, Open"            (jump back into the meet)
                 Completed → "View Results"          (ghost, recap is the action)
               Edit / Audit Log / Import Roster / Delete demote into
               the ⋯ overflow menu so they don't compete with the
               primary affordance. -->
          <div class="actions">
            <!-- Status-aware primary action. Each path deep-
                 links into the screen the operator's most
                 likely to want next. -->
            <RouterLink v-if="ev.status === 'Upcoming'"
                        :to="`/control?event=${ev.id}`"
                        class="btn btn-primary btn-sm"
                        v-tip="$msg('Open the Control Room with this event preselected — drive check-in, randomise, sign-off, and start the meet')">
              {{ $msg('Open Control Room →') }}
            </RouterLink>
            <RouterLink v-else-if="ev.status === 'Live'"
                        :to="`/control?event=${ev.id}`"
                        class="btn btn-live btn-sm"
                        v-tip="$msg('Live — drop back into the Control Room')">
              {{ $msg('🔴 LIVE — Open') }}
            </RouterLink>
            <RouterLink v-else
                        :to="`/scoreboard/${ev.id}`"
                        class="btn btn-ghost btn-sm"
                        v-tip="$msg('View the recap — podium, full standings, dive-by-dive')">
              {{ $msg('View Results') }}
            </RouterLink>
            <!-- ⋯ overflow: secondary maintenance actions the operator
                 only touches occasionally. Edit / Audit Log / Import
                 Roster / Delete all live here so the row reads as a
                 single primary action at rest. -->
            <div class="dropdown-host">
              <button class="btn btn-ghost btn-sm btn-icon"
                      :aria-expanded="overflowOpenEventId === ev.id"
                      v-tip="$msg('More actions')"
                      @click.stop="toggleOverflow(ev.id)">⋯</button>
              <div v-if="overflowOpenEventId === ev.id" class="event-overflow-menu">
                <!-- State-relevant actions for this event (seed / advance /
                     teams / view results), moved off the row so the
                     status-aware primary stands alone. Same conditions +
                     handlers as before, just one click away in the menu
                     now. -->
                <button v-if="ev.event_type === 'team'"
                        class="dropdown-item"
                        @click="openTeamsModal(ev); overflowOpenEventId = null">{{ $msg('Teams…') }}</button>
                <button v-if="(ev.event_format === 'preliminary' || ev.event_format === 'semifinal')
                              && eventHasNextStage(ev)
                              && ev.status === 'Completed'"
                        class="dropdown-item"
                        @click="openAdvanceModal(ev); overflowOpenEventId = null"
                        v-tip="$msg('Choose top N + reserves + dive order, preview the ranking, and seed the next stage')">
                  {{ $msg('Advance to next stage →') }}
                </button>
                <button v-if="ev.event_format === 'super_final_h2h' && ev.status === 'Upcoming'"
                        class="dropdown-item"
                        @click="superFinalModals?.openH2hModal(ev); overflowOpenEventId = null"
                        v-tip="$msg('Seed the 6 H2H pairs from the Stop-1 ranking. {0}', RULE_REFERENCES.superFinalH2H)">
                  {{ $msg('🥊 Seed Head-to-Head') }}
                </button>
                <button v-if="ev.event_format === 'super_final_h2h' && ev.status !== 'Upcoming'"
                        class="dropdown-item"
                        @click="superFinalModals?.openH2hResultsModal(ev); overflowOpenEventId = null"
                        v-tip="$msg('See pair-by-pair winners — divers who advance to the Semi Final')">
                  {{ $msg('View pair results') }}
                </button>
                <button v-if="ev.event_format === 'super_final_semi' && ev.status === 'Upcoming'"
                        class="dropdown-item"
                        @click="superFinalModals?.openSfSeedModal(ev); overflowOpenEventId = null"
                        v-tip="$msg('Seed the Semi Final from the 6 H2H winners. {0}', RULE_REFERENCES.superFinalSemi)">
                  {{ $msg('Seed Semi Final') }}
                </button>
                <button v-if="ev.event_format === 'super_final_final' && ev.status === 'Upcoming'"
                        class="dropdown-item"
                        @click="superFinalModals?.openFSeedModal(ev); overflowOpenEventId = null"
                        v-tip="$msg('Seed the Final with the top 2 from each SF group. {0}', RULE_REFERENCES.superFinalFinal)">
                  {{ $msg('Seed Final') }}
                </button>
                <button v-if="ev.event_format === 'super_final_final' && ev.status === 'Completed'"
                        class="dropdown-item"
                        @click="superFinalModals?.openSuperFinalRankingsModal(ev); overflowOpenEventId = null"
                        v-tip="$msg('Official Super Final rankings. {0}', RULE_REFERENCES.superFinalRankings)">
                  {{ $msg('View Super Final rankings') }}
                </button>
                <!-- Host-side actions (event belongs to caller's
                     org or sysadmin). Visiting orgs see only the
                     "Withdraw participation" item since they
                     can't edit, delete, or import roster on a
                     foreign-hosted event. -->
                <template v-if="auth.user?.is_system_admin || ev.org_id === auth.user?.org_id">
                  <button class="dropdown-item"
                          @click="openEdit(ev); overflowOpenEventId = null">
                    {{ $msg('Edit event') }}
                  </button>
                  <!-- The panel is seated on its own page. Deep-link with
                       this event picked, so a club admin (who has no
                       dashboard tile for it) can reach it from the row. -->
                  <RouterLink :to="`/assign-judges?event=${ev.id}`"
                              class="dropdown-item"
                              data-testid="event-assign-judges"
                              v-tip="ev.number_of_judges
                                ? $msg('Seat the {0}-judge panel for this event, in order', ev.number_of_judges)
                                : $msg('Seat the judge panel for this event, in order')">
                    {{ $msg('Assign judges…') }}
                  </RouterLink>
                  <RouterLink v-if="!clubMode" :to="`/events/${ev.id}/audit`"
                              class="dropdown-item">
                    {{ $msg('Audit log') }}
                  </RouterLink>
                  <button class="dropdown-item"
                          @click="openRosterImport(ev); overflowOpenEventId = null">
                    {{ $msg('Import roster…') }}
                  </button>
                  <button v-if="!clubMode" class="dropdown-item"
                          @click="openPartOrgsModal(ev); overflowOpenEventId = null"
                          v-tip="$msg('Invite other federations\' divers to enter this event')">
                    {{ $msg('Federations…') }}
                  </button>
                  <button class="dropdown-item dropdown-item-danger"
                          @click="deleteEvent(ev.id); overflowOpenEventId = null">
                    {{ $msg('Delete event') }}
                  </button>
                </template>
                <template v-else>
                  <!-- Visiting federation overflow: single destructive
                       action, withdraw our participation. Event
                       belongs to a different host so we can't edit or
                       delete it. -->
                  <div class="dropdown-item-static">
                    {{ $msg('Hosted by') }} {{ ev.org_name || $msg('another federation') }}
                  </div>
                  <button class="dropdown-item dropdown-item-danger"
                          @click="selfWithdrawFromEvent(ev); overflowOpenEventId = null"
                          v-tip="$msg('Stop your divers entering this event. Existing entries stay intact.')">
                    {{ $msg('Withdraw participation') }}
                  </button>
                </template>
              </div>
            </div>
          </div>
        </div>
        </div>
        <!-- /events-list -->
        </section>
        <!-- /mgr-acc-body -->
      </div>
      <!-- /mgr-acc-section -->
    </div>
    <!-- /mgr-accordion -->
  </div>
  <!-- /main -->

  <!-- Edit modal -->
  <div v-if="showEditModal" class="mgr-form-page">
    <div class="mgr-form-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1.5rem">
        <h2 style="font-size:22px">{{ $t('manager.modals.edit_event_title') }}</h2>
        <button class="btn btn-ghost btn-sm" @click="showEditModal = false">{{ $t('manager.modals.cancel') }}</button>
      </div>
      <form @submit.prevent="saveEdit" class="form-stack">
        <div class="field">
          <label class="label">{{ $msg('Event Name') }}</label>
          <input class="input" v-model="editName" required>
        </div>
        <div class="field">
          <label class="label">{{ $msg('Event Type') }}</label>
          <select class="select" v-model="editType">
            <option value="individual">{{ $msg('Individual') }}</option>
            <option value="synchro_pair">{{ $msg('Synchronised Pair') }}</option>
            <option value="team">{{ $msg('Team (World Aquatics)') }}</option>
          </select>
        </div>
        <div class="field">
          <label class="label">{{ $msg('Gender Category') }}</label>
          <select class="select" v-model="editGender">
            <option value="Female">{{ $msg('Female') }}</option>
            <option value="Male">{{ $msg('Male') }}</option>
            <option value="Mixed">{{ $msg('Mixed') }}</option>
          </select>
        </div>

        <!-- Structured Age Group / Division, mirrors the Create modal
             so an operator can change it post-event. -->
        <div class="field">
          <label class="label">{{ $msg('Age Group / Division') }}</label>
          <select class="select" v-model="editAgeChoice">
            <option value="">{{ $msg('— Un-bracketed —') }}</option>
            <optgroup :label="$msg('Age Group (WA Article 13)')">
              <option value="junior:D">{{ $msg('Group D — 11 and under') }}</option>
              <option value="junior:C">{{ $msg('Group C — 12/13') }}</option>
              <option value="junior:B">{{ $msg('Group B — 14/15') }}</option>
              <option value="junior:A">{{ $msg('Group A — 16-18') }}</option>
              <option value="age:masters">{{ $msg('Masters (specify range)') }}</option>
            </optgroup>
            <option value="open">{{ $msg('Open') }}</option>
            <option value="other">{{ $msg('Other (custom)') }}</option>
          </select>

          <input v-if="editAgeChoice === 'age:masters'"
                 class="input" v-model="editAgeMasters"
                 :placeholder="$msg('Masters range — e.g. &quot;30-34&quot;, &quot;M40+&quot;, &quot;70+&quot;')"
                 style="margin-top:0.5rem">
          <input v-if="editAgeChoice === 'other'" class="input"
                 v-model="editAgeOther"
                 :placeholder="$msg('e.g. &quot;Para Class S1&quot;, &quot;Ex-Pat Open&quot;')"
                 style="margin-top:0.5rem">

          <p class="hint" v-if="editAgeGroup && !editAgeWouldRewrite" style="margin-top:0.4rem">
            {{ $msg('Stored as') }} <strong>{{ editAgeGroup }}</strong>.
          </p>
          <!-- Legacy-format warning. Surfaces when the event was saved
               with a pre-rework string ("11 and under" etc.) and saving
               now would silently rewrite the column to the new
               canonical "Junior Group X" form. Operator can either
               accept the migration or tick Keep legacy text to send the
               original string back verbatim. Hidden once the operator
               decides, `editAgeWouldRewrite` flips false when Keep
               legacy is checked. -->
          <div v-if="editAgeWouldRewrite" class="msg msg-warning age-legacy-warning"
               style="margin-top:0.5rem">
            <strong>{{ $msg('Heads up — this event\'s age group is stored as') }}
              <code>{{ editAgeOriginal }}</code></strong>{{ $msg('. Saving as-is will rewrite the column to') }}
            <code>{{ editAgeGroup }}</code> {{ $msg('(same age band, new naming convention from the WA Article 13 rework). That can break any downstream report or saved filter that matches the old text.') }}
            <label class="checkbox-row" style="margin-top:0.4rem">
              <input type="checkbox" v-model="editAgeKeepLegacy">
              {{ $msg('Keep legacy text — save as') }} <code>{{ editAgeOriginal }}</code>
            </label>
          </div>
          <p class="hint" v-else-if="editAgeKeepLegacy && editAgeWasLegacy"
             style="margin-top:0.4rem">
            {{ $msg('Will keep stored as') }} <strong>{{ editAgeOriginal }}</strong>
            {{ $msg('(legacy format preserved).') }}
          </p>
        </div>

        <div class="field">
          <label class="label">{{ $msg('Board / Platform Height') }}</label>
          <select class="select" v-model="editHeight" :disabled="editMixedHeight">
            <option value="">{{ $msg('— Select Height —') }}</option>
            <option value="0m">{{ $msg('Poolside (0m)') }}</option>
            <option value="1m">{{ $msg('1m Springboard') }}</option>
            <option value="3m">{{ $msg('3m Springboard') }}</option>
            <option value="5m">{{ $msg('5m Platform') }}</option>
            <option value="7.5m">{{ $msg('7.5m Platform') }}</option>
            <option value="10m">{{ $msg('10m Platform') }}</option>
          </select>
          <label class="checkbox-row">
            <input type="checkbox" v-model="editMixedHeight">
            {{ $msg('Mixed-board event') }}
          </label>
        </div>
        <div class="field">
          <label class="label">{{ $msg('Judge Panel Size') }}</label>
          <select class="select" v-model="editJudges">
            <option v-if="editType !== 'synchro_pair'" value="3">{{ $msg('3 Judges') }}</option>
            <option v-if="editType !== 'synchro_pair'" value="5">{{ $msg('5 Judges') }}</option>
            <option value="7">{{ $msg('7 Judges') }}</option>
            <option value="9">{{ $msg('9 Judges') }}</option>
            <option value="11">{{ $msg('11 Judges') }}</option>
          </select>
        </div>
        <div class="field">
          <label class="checkbox-row">
            <input type="checkbox" v-model="editEnforceSignoff">
            {{ $msg('Enforce referee sign-off') }}
          </label>
          <p class="hint">
            {{ $msg('When on, only the referee can sign off — via push, code, or credential entry.') }}
          </p>
        </div>
        <div class="field">
          <label class="checkbox-row">
            <input type="checkbox" v-model="editIsRehearsal">
            {{ $msg('Rehearsal / dry-run event') }}
          </label>
          <p class="hint">
            {{ $msg('Rehearsal scores do not publish to archive, analytics, emails, or records.') }}
          </p>
        </div>
        <!-- Round dives: same editor as the New Event modal, pre-populated
             from /api/events/:id/round-dives so the operator can re-pin
             or unpin dives, add/remove rounds, or override per-slot
             board heights for mixed events. -->
        <RoundDivesEditor
          ref="editRoundDivesEditor"
          v-model="editRoundDives"
          :height="editHeight"
          :mixed-height="editMixedHeight"
          :dive-directory="diveDirectory"
          @request-new-dive="onRequestNewDive('edit', $event)"
        />

        <!-- Round structure (sections): was missing from the Edit modal
             entirely, added in migration 039 alongside the prescribed-
             dives editor so an operator can change DD limits /
             min-distinct-groups after the fact. -->
        <div class="field rr-editor">
          <label class="label" style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem">
            <span>{{ $msg('Round structure (optional)') }}</span>
            <span v-if="editRoundSections.length" class="rr-total"
                  :class="{ 'rr-total-mismatch': editSectionsRoundsTotal !== editRoundDives.length }">
              {{ editSectionsRoundsTotal }} / {{ editRoundDives.length }} {{ $msg('rounds') }}
            </span>
          </label>
          <p class="hint" v-if="!editRoundSections.length" style="margin-bottom:0.5rem">
            {{ $msg('Add a section to split the rounds into per-section DD sums or &quot;different groups&quot; rules.') }}
          </p>
          <div v-for="(s, i) in editRoundSections" :key="i" class="rr-section">
            <div class="rr-section-row">
              <input class="input rr-label" type="text" v-model="s.label" :placeholder="$msg('Section name (e.g. Voluntary)')">
              <button type="button" class="btn btn-ghost btn-sm rr-remove"
                      @click="removeRoundSection(editRoundSections, i)" v-tip="$msg('Remove section')">✕</button>
            </div>
            <div class="rr-section-row">
              <label class="rr-cell">
                <span class="rr-cell-label">{{ $msg('Rounds') }}</span>
                <input class="input" type="number" min="1" max="12" v-model="s.rounds">
              </label>
              <label class="rr-cell">
                <span class="rr-cell-label">{{ $msg('DD limit (sum)') }}</span>
                <input class="input" type="number" min="0" max="50" step="0.1"
                       v-model="s.dd_limit" :placeholder="$msg('Unlimited')">
              </label>
              <label class="rr-cell">
                <span class="rr-cell-label">{{ $msg('Min different groups') }}</span>
                <input class="input" type="number" min="1" max="6"
                       v-model="s.min_distinct_groups" placeholder="—">
              </label>
            </div>
          </div>
          <div class="rr-actions">
            <button type="button" class="btn btn-ghost btn-sm" @click="addRoundSection(editRoundSections)">
              {{ $msg('+ Add section') }}
            </button>
          </div>
          <p class="hint hint-warn"
             v-if="editRoundSections.length && editSectionsRoundsTotal !== editRoundDives.length">
            {{ $msg('Section round counts (') }}{{ editSectionsRoundsTotal }}{{ $msg(') don\'t match the event\'s total rounds (') }}{{ editRoundDives.length }}).
          </p>
        </div>

        <!-- Entries-close deadline. Blank to clear, otherwise
             divers can't submit past this moment. -->
        <div class="field">
          <label class="label">{{ $msg('Entries Close (optional)') }}</label>
          <input class="input" type="datetime-local" v-model="editEntriesCloseAt">
          <p class="hint" v-if="editEntriesCloseAt">
            {{ $msg('Divers can submit until this moment. Clear the field to re-open entries.') }}
          </p>
          <p class="hint" v-else>
            {{ $msg('No deadline set — entries close when the event goes Live.') }}
          </p>
        </div>
        <template v-if="editId && canEditFees">
          <EntryFeeEditor :event-id="editId" />
          <LateFeeEditor :event-id="editId" />
          <PenaltyFeesEditor :event-id="editId" />
          <EventPenaltiesPanel :event-id="editId" />
        </template>
        <div v-if="editErr" class="msg msg-error">{{ editErr }}</div>
        <button type="submit" class="btn btn-primary-lg">{{ $t('manager.modals.edit_event_submit') }}</button>
      </form>
    </div>
  </div>

  <!-- Create Dive sub-modal: opened from a round-dive picker when the
       operator types a search that doesn't match any existing
       directory entry. Mirrors the create form on /dive-directory but
       inline so the operator never leaves event creation. -->
  <div v-if="showCreateDiveModal" class="modal-backdrop"
       @click.self="closeCreateDiveModal" style="z-index:1100">
    <div class="modal modal-create-dive" @click.stop style="max-width:480px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1.25rem">
      <h2 style="font-size:20px">{{ $t('manager.modals.create_dive_title') }}</h2>
      <button class="btn btn-ghost btn-sm" @click="closeCreateDiveModal">{{ $t('manager.modals.cancel_x') }}</button>
    </div>
    <p class="hint" style="margin-bottom:1rem">
      {{ $msg('The dive will be added to your federation\'s custom directory and become available to every event. Use the canonical World Aquatics dive code (e.g.') }} <code>5132</code>{{ $msg(') for cross-federation matching.') }}
    </p>
    <form @submit.prevent="submitCreateDive" class="form-stack">
      <div class="field" style="display:flex;gap:0.5rem">
        <div style="flex:1">
          <label class="label">{{ $msg('Dive Code') }}</label>
          <input class="input" v-model="newDiveCode" placeholder="e.g. 5132" maxlength="6" required>
        </div>
        <div style="flex:1">
          <label class="label">{{ $msg('Position') }}</label>
          <select class="select" v-model="newDivePosition">
            <option value="A">{{ $msg('A — Straight') }}</option>
            <option value="B">{{ $msg('B — Pike') }}</option>
            <option value="C">{{ $msg('C — Tuck') }}</option>
            <option value="D">{{ $msg('D — Free') }}</option>
          </select>
        </div>
      </div>
      <div class="field" style="display:flex;gap:0.5rem">
        <div style="flex:1">
          <label class="label">{{ $msg('Height') }}</label>
          <select class="select" v-model="newDiveHeight">
            <option value="0m">{{ $msg('0m — Poolside') }}</option>
            <option value="1m">1m</option>
            <option value="3m">3m</option>
            <option value="5m">5m</option>
            <option value="7.5m">7.5m</option>
            <option value="10m">10m</option>
          </select>
        </div>
        <div style="flex:1">
          <label class="label">{{ $msg('Degree of Difficulty (DD)') }}</label>
          <input class="input" type="number" min="0.1" max="9.9" step="0.1"
                 v-model="newDiveDd" placeholder="e.g. 2.4" required>
        </div>
      </div>
      <div class="field">
        <label class="label">{{ $msg('Description (optional)') }}</label>
        <input class="input" v-model="newDiveDescription"
               :placeholder="$msg('e.g. Forward 1½ Som with 1 Twist')" maxlength="280">
      </div>
      <div v-if="newDiveErr" class="msg msg-error">{{ newDiveErr }}</div>
      <button type="submit" class="btn btn-primary" :disabled="newDiveBusy">
        {{ newDiveBusy ? $t('manager.modals.saving') : $t('manager.modals.create_dive_submit') }}
      </button>
    </form>
    </div>
  </div>

  <!-- New Meet modal: moved out of the inline page so the Meet
       Manager toolbar can offer "+ New Meet" alongside "+ New Event"
       without crowding the main column. -->
  <div v-if="showCreateMeetModal" class="mgr-form-page">
    <div class="mgr-form-card modal-create-meet" style="max-width:560px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1.25rem">
        <h2 style="font-size:20px">{{ $t('manager.modals.new_meet_title') }}</h2>
        <button class="btn btn-ghost btn-sm" @click="showCreateMeetModal = false">{{ $t('manager.modals.cancel_x') }}</button>
      </div>
      <p class="hint" style="margin-bottom:1rem">
        {{ $msg('A meet bundles one or more events under a single name — useful for multi-day championships. Leave standalone for one-off events.') }}
      </p>
      <form @submit.prevent="createMeet" class="form-stack">
        <div class="field">
          <label class="label">{{ $msg('Meet Name') }}</label>
          <input class="input" v-model="meetForm.name" :placeholder="$msg('e.g. 2026 National Open')" required>
        </div>
        <div class="field">
          <label class="label">{{ $msg('Venue (optional)') }}</label>
          <input class="input" v-model="meetForm.venue" :placeholder="$msg('e.g. Sydney Olympic Aquatic Centre')">
        </div>
        <div class="field" style="display:flex;gap:0.5rem">
          <div style="flex:1">
            <label class="label">{{ $msg('Start Date') }}</label>
            <input class="input" type="date" v-model="meetForm.start_date">
          </div>
          <div style="flex:1">
            <label class="label">{{ $msg('End Date') }}</label>
            <input class="input" type="date" v-model="meetForm.end_date">
          </div>
        </div>
        <div v-if="clubMode && hostOptions.length > 1" class="field">
          <label class="label" for="meet-host">{{ $t('manager.club_mode.hosted_by') }}</label>
          <select id="meet-host" class="select" v-model="meetForm.host" required>
            <option value="">{{ $t('manager.club_mode.pick_host') }}</option>
            <option v-for="h in hostOptions" :key="h.value" :value="h.value">{{ h.label }}</option>
          </select>
        </div>
        <div class="field">
          <label class="label" for="new-meet-represent">{{ $t('manager.represent.label') }}</label>
          <select id="new-meet-represent" class="select" v-model="meetRepresent">
            <option value="country">{{ $t('manager.represent.country') }}</option>
            <option value="region">{{ $t('manager.represent.region') }}</option>
            <option value="club">{{ $t('manager.represent.club') }}</option>
          </select>
          <p class="hint">{{ $t('manager.represent.hint') }}</p>
        </div>
        <div v-if="meetFormErr" class="msg msg-error">{{ meetFormErr }}</div>
        <button type="submit" class="btn btn-primary">{{ $t('manager.modals.new_meet_submit') }}</button>
      </form>
    </div>
  </div>

  <!-- Edit Meet modal: name / dates / venue / description / sponsor
       branding incl. the multi-logo manager (migration 045). Opened
       from the per-meet Edit button; openEditMeet fetches the full row
       first, then mounts the component with the hydrated form. `saved`
       triggers a meets reload. -->
  <EditMeetModal
    v-if="editingMeet"
    :meet-id="editingMeet.id"
    :initial-form="editingMeet.form"
    @close="editingMeet = null"
    @saved="loadMeets"
  />

  <!-- Advance to next stage modal: opens from the prelim/semi row's
       Completed-state action. Preview + confirm state live in the
       component; v-if mount re-fetches per open. A successful advance
       changes statuses/rosters server-side, so `advanced` triggers a
       full event reload. -->
  <AdvanceStageModal
    v-if="advanceModalEvent"
    :event="advanceModalEvent"
    @close="advanceModalEvent = null"
    @advanced="loadEvents"
  />

  <!-- Super Final modals (DWC 2026 Appendix 3). The five SF
       dialogs live in their own component; this view holds a
       template ref so the event-row buttons can call into them. -->
  <SuperFinalModals ref="superFinalModals" @refresh-events="loadEvents" />

  <!-- Meet readiness report: state + fetch live in the component;
       v-if mount re-fetches per open. -->
  <MeetReadinessModal
    v-if="readinessMeet"
    :meet="readinessMeet"
    @close="readinessMeet = null"
  />

  <!-- Team enrolment modal: lists + busy state live in the component;
       v-if mount re-fetches per open. -->
  <TeamsEnrolmentModal
    v-if="teamsModalEvent"
    :event="teamsModalEvent"
    @close="teamsModalEvent = null"
  />

  <!-- Participating-orgs modal: invite OTHER federations' divers to
       enter this event. List/invite state lives in the component; v-if
       mount re-fetches per open. `count-changed` keeps the row's
       International chip in sync without a full refetch. -->
  <ParticipatingOrgsModal
    v-if="partOrgsModalEvent"
    :event="partOrgsModalEvent"
    @close="partOrgsModalEvent = null"
    @count-changed="bumpParticipatingCount(partOrgsModalEvent.id, $event)"
  />

  <!-- Roster CSV import modal: state + handlers live in the component;
       v-if mount resets it per open. -->
  <RosterImportModal
    v-if="rosterModalEvent"
    :event="rosterModalEvent"
    @close="rosterModalEvent = null"
  />
</template>

<style scoped src="./ManagerView.css"></style>
