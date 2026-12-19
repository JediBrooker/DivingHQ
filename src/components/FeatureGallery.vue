<script setup>
// The public tour uses the guide's example meets. Visitors can inspect
// restricted screens here without opening a protected route.
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { ArrowLeft, ArrowRight, BookOpen, Maximize2, X } from '@lucide/vue'
import { useFeaturesStore } from '@/stores/features'
import { useBodyScrollLock } from '@/composables/useBodyScrollLock'
import BaseModal from './BaseModal.vue'

const features = useFeaturesStore()
const gallery = ref(null)
const category = ref(null)
const preview = ref(null)
const zoomed = ref(false)

function shot(image, title, description, topic, flag) {
  return { src: `/guide-screenshots/${image}.png`, title, description, topic, flag }
}
function tile(image, key, topic) {
  return shot(image, `dashboard.tiles.${key}_title`, `dashboard.tiles.${key}_desc`, topic)
}
const groups = [
  {
    label: 'home.features.meet_manager_title',
    items: [
      shot('meet-manager', 'home.features.meet_manager_title', 'guide.tile.meet_manager.sub', 'setting-up-a-meet'),
      shot('new-event-modal', 'home.how.step01_title', 'home.features.meet_manager_desc', 'setting-up-a-meet'),
      shot('session-scheduler-timeline', 'scheduler.title', 'scheduler.subtitle', 'session-scheduler'),
      shot('schedule-conflict-drawer', 'scheduler.conflicts.drawer_title', 'home.features.conflicts', 'session-scheduler'),
      tile('teams', 'teams', 'setting-up-a-meet'),
      shot('assign-judges', 'dashboard.tiles.assign_judges_title', 'dashboard.tiles.assign_judges_desc', 'setting-up-a-meet'),
      shot('control-room-premeet-checklist', 'dashboard.sections.event_readiness', 'home.features.readiness', 'running-a-meet'),
    ],
  },
  {
    label: 'meet_day.page_label',
    items: [
      shot('control-room-simultaneous', 'control.page_label', 'guide.tile.control_room.sub', 'running-a-meet'),
      shot('judge', 'home.features.judge_terminal_title', 'guide.tile.judge.sub', 'judging'),
      shot('sign-off-codes', 'dashboard.tiles.sign_off_title', 'home.features.signoff', 'running-a-meet'),
      shot('score-audit', 'score_audit.title', 'score_audit.subtitle', 'admin-tasks'),
      shot('offline-connection-indicator', 'guide.next.bookmark_offline', 'guide.role.judge.step_4', 'offline-competitions'),
      shot('meet-day', 'meet_day.page_label', 'dashboard.diver_panel.live_meta', 'diver-portal'),
    ],
  },
  {
    label: 'scoreboard.page_label',
    items: [
      tile('scoreboard-live', 'scoreboard', 'scoreboard'),
      shot('results-archive', 'home.features.archive', 'home.features.archive_desc', 'scoreboard'),
      shot('records', 'records.title', 'records.intro', 'scoreboard'),
      shot('judge-analysis', 'dashboard.judge_panel.analysis_title', 'dashboard.judge_panel.analysis_desc', 'judging'),
      shot('broadcast-overlay-picker', 'scoreboard.stream_overlay', 'control.modals.broadcast_sub_obs', 'scoreboard'),
      shot('control-room-venue-bridge', 'scoreboard.broadcast', 'control.modals.broadcast_sub_dak', 'venue-integration'),
    ],
  },
  {
    label: 'nav.group.training',
    items: [
      shot('competitor', 'home.features.diver_portal_title', 'home.features.diver_portal_desc', 'diver-portal'),
      tile('coach', 'coach', 'diver-portal'),
      tile('diver-profile', 'profile', 'diver-portal'),
      tile('compare', 'compare', 'diver-portal'),
      shot('dive-directory', 'guide.tile.dive_directory.label', 'guide.tile.dive_directory.sub', 'diver-portal'),
      shot('juniors-confirmed', 'juniors.title', 'juniors.intro', 'junior-divers'),
      shot('classes-manage', 'classes.title', 'classes.subtitle', 'classes', 'classes'),
    ],
  },
  {
    label: 'nav.group.organisation',
    items: [
      shot('register', 'home.clubs.step1_title', 'home.clubs.step1_desc', 'quick-start'),
      tile('clubs', 'clubs', 'admin-tasks'),
      tile('user-manager', 'users', 'roles-and-permissions'),
      shot('inbox', 'inbox.heading', 'inbox.subtitle', 'features'),
      shot('rtl-arabic-layout', 'locale.switcher_label', 'home.features.languages', 'languages'),
      shot('payments-admin-overview', 'payments.admin.title', 'guide.next.bookmark_payments_desc', 'payments', 'payments'),
    ],
  },
]

// Lead the unfiltered gallery with the operator, judge and spectator views.
const highlights = ['control.page_label', 'home.features.judge_terminal_title', 'dashboard.tiles.scoreboard_title']
const visible = computed(() => {
  const items = groups
    .filter(group => !category.value || group.label === category.value)
    .flatMap(group => group.items)
    .filter(item => !item.flag || features.enabled(item.flag))
  if (category.value) return items
  return [...items.filter(item => highlights.includes(item.title)), ...items.filter(item => !highlights.includes(item.title))]
})

const current = computed(() => visible.value[preview.value])
useBodyScrollLock().lockWhile(computed(() => !!current.value))

function show(index) {
  zoomed.value = false
  preview.value = (index + visible.value.length) % visible.value.length
}
function close() {
  preview.value = null
}

onMounted(() => {
  if (window.location.hash === '#features') gallery.value.scrollIntoView()
})
</script>

<template>
  <section id="features" ref="gallery" aria-labelledby="features-title">
    <header>
      <p class="eyebrow">{{ $t('home.features.section_label') }}</p>
      <h2 id="features-title">{{ $t('home.features.explore') }}</h2>
      <div class="filters" role="group" aria-labelledby="features-title">
        <button class="btn btn-ghost" :aria-pressed="category === null" @click="category = null">{{ $t('inbox.filter_all') }}</button>
        <button v-for="group in groups" :key="group.label" class="btn btn-ghost"
                :aria-pressed="category === group.label" @click="category = group.label">
          {{ $t(group.label) }}
        </button>
      </div>
    </header>

    <ul class="gallery">
      <li v-for="(item, i) in visible" :key="item.src">
        <button class="feature" aria-haspopup="dialog" :aria-label="$t(item.title)" @click="show(i)">
          <span class="screen">
            <img :src="item.src" :alt="$t(item.title)" loading="lazy" decoding="async">
            <span class="expand"><Maximize2 :size="16" aria-hidden="true" /></span>
          </span>
          <strong>{{ $t(item.title) }}</strong>
          <span class="description">{{ $t(item.description) }}</span>
        </button>
      </li>
    </ul>
    <RouterLink class="btn btn-ghost guide" to="/guide/features">
      <BookOpen :size="16" aria-hidden="true" />{{ $t('guide.next.bookmark_features') }}
    </RouterLink>

    <BaseModal v-if="current" max-width="1200px" @close="close">
      <template #default="{ titleId }">
        <div class="viewer" @keydown.left.prevent="show(preview - 1)" @keydown.right.prevent="show(preview + 1)">
          <div class="bar">
            <h3 :id="titleId">{{ $t(current.title) }}</h3>
            <button class="btn btn-ghost" @click="close"><X :size="16" aria-hidden="true" />{{ $t('common.close') }}</button>
          </div>
          <div :key="current.src" class="viewport">
            <button class="zoom" :class="{ enlarged: zoomed }" :aria-pressed="zoomed" @click="zoomed = !zoomed">
              <img :src="current.src" :alt="$t(current.title)">
            </button>
          </div>
          <div class="bar">
            <RouterLink class="guide-topic" :to="'/guide/' + current.topic">{{ $t('guide.open_guide') }}</RouterLink>
            <div class="pager">
              <button class="btn btn-ghost" v-tip.fixed="$t(visible.at(preview - 1).title)" @click="show(preview - 1)">
                <ArrowLeft :size="17" aria-hidden="true" />
              </button>
              <span aria-live="polite">{{ preview + 1 }} / {{ visible.length }}</span>
              <button class="btn btn-ghost" v-tip.fixed="$t(visible[(preview + 1) % visible.length].title)" @click="show(preview + 1)">
                <ArrowRight :size="17" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </template>
    </BaseModal>
  </section>
</template>

<style scoped>
#features { text-align: center; scroll-margin-top: 3rem; }
.eyebrow { color: var(--accent); margin: 0; font-size: 12px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; }
h2 { margin: .6rem 0 1.5rem; font-size: 32px; letter-spacing: -.025em; }
.filters, .bar, .pager { display: flex; align-items: center; gap: .5rem; }
.filters, .bar { flex-wrap: wrap; }
.filters { justify-content: center; margin-bottom: 2rem; }
.btn { min-height: 42px; white-space: normal; }
.filters .btn { border-radius: var(--radius-pill); }
.filters [aria-pressed="true"] { background: var(--accent); color: var(--fg-on-accent); border-color: var(--accent); }
.gallery { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1.25rem; list-style: none; margin: 0; padding: 0; }
.feature {
  display: flex; flex-direction: column; width: 100%; height: 100%; padding: 0; text-align: start;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg);
  overflow: hidden; box-shadow: var(--shadow-sm); color: var(--fg); font: inherit; cursor: zoom-in;
}
.feature:hover, .feature:focus-visible { border-color: var(--accent); box-shadow: var(--shadow-md); }
.feature strong { padding: 1rem 1.1rem .35rem; font-size: 17px; }
.description { padding: 0 1.1rem 1.2rem; font-size: 14px; line-height: 1.5; color: var(--fg-2); }
.screen { width: 100%; aspect-ratio: 16 / 10; position: relative; border-bottom: 1px solid var(--border); background: var(--surface-2); }
.screen img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
.expand { display: grid; place-items: center; position: absolute; inset-inline-end: .65rem; bottom: .65rem; padding: .45rem;
  border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-sm); color: var(--accent); }
.guide { margin-top: 2rem; }
.bar { justify-content: space-between; padding: .8rem 1.2rem; }
.bar h3 { font-size: 18px; margin: 0; }
.pager { font: 13px var(--font-mono); }
.guide-topic { color: var(--accent); font-size: 14px; }
.viewport { overflow: auto; max-height: 66dvh; background: var(--surface-2); }
.zoom { display: block; padding: 0; border: 0; background: transparent; margin: auto; cursor: zoom-in; width: 100%; }
.zoom img { display: block; max-width: 100%; max-height: 66dvh; margin: auto; }
.enlarged { cursor: zoom-out; width: max-content; }
.enlarged img { max-height: none; max-width: none; }
@media (max-width: 940px) { .gallery { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 620px) {
  .gallery { grid-template-columns: minmax(0, 1fr); }
  .filters .btn, .bar .btn { padding-inline: .7rem; }
  .pager { margin-inline: auto; }
  .bar { padding: .8rem; }
  h2 { font-size: 26px; }
}
</style>
