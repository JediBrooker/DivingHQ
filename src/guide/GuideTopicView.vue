<script setup>
import { computed, shallowRef, watch, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { setPageTitle } from '@/lib/pageTitle'
import { visibleSections, getTopicBySlug, getAdjacentTopics, loadTopicMarkdown } from './topics.js'
import LocaleSwitcher from '@/components/LocaleSwitcher.vue'
import ThemeToggle from '@/components/ThemeToggle.vue'
import MarkdownArticle from '@/components/MarkdownArticle.vue'
import LoadError from '@/components/LoadError.vue'
import { useFeaturesStore } from '@/stores/features'

const route = useRoute()

// Topics for switched-off areas (payments, classes) are left out of the
// sidebar and pager, and a direct link to one reads as not found.
const features = useFeaturesStore()
const isOn = (key) => features.enabled(key)
const sections = computed(() => visibleSections(isOn))

const slug = computed(() => route.params.topic)
const topic = computed(() => getTopicBySlug(slug.value, isOn))
const adjacent = computed(() => getAdjacentTopics(slug.value, isOn))

// Each topic's markdown is its own chunk (topics.js), fetched on the way in.
// `loaded` records which slug the text belongs to. A slow response for a
// topic you've already left gets dropped, and the previous article is never
// left up under the new topic's name, where a #heading with the same id
// could catch the scroll below.
const loaded = shallowRef({ slug: null, md: '', failed: false })
const current = computed(() => (loaded.value.slug === slug.value ? loaded.value : null))
const md = computed(() => current.value?.md || '')
const loadFailed = computed(() => !!current.value?.failed)
watch(() => topic.value?.slug, async (want) => {
  if (!want || loaded.value.slug === want) return
  try {
    const text = await loadTopicMarkdown(want)
    if (slug.value === want) loaded.value = { slug: want, md: text, failed: false }
  } catch (err) {
    // Most likely a tab left open across a deploy, asking for a chunk the
    // new build doesn't have, or we're offline and never fetched this topic.
    // Say so, and let Retry reload onto the current build. Never reload by
    // ourselves: offline the service worker hands back the same shell and
    // it would just loop.
    console.warn(`[guide] couldn't load the "${want}" topic`, err)
    if (slug.value === want) loaded.value = { slug: want, md: '', failed: true }
  }
}, { immediate: true })
function reloadPage() { location.reload() }

// The router has no scrollBehavior. A new topic starts at the top, unless
// the link named a heading (/guide/roles-and-permissions#claims), in which
// case go there once the article has rendered. Headings get their ids from
// src/lib/markdown.js. md is watched too because on a new topic the heading
// only exists once its chunk has arrived: the first pass sends the page to
// the top, and the pass when the markdown lands finds the heading.
function headingFor(hash) {
  if (!hash) return null
  try {
    return document.getElementById(decodeURIComponent(hash.slice(1)))
  } catch {
    return null // a mangled %-escape in a hand-typed URL
  }
}
watch([slug, () => route.hash, md], ([newSlug, hash], old) => nextTick(() => {
  const el = headingFor(hash)
  if (el) el.scrollIntoView()
  else if (!old || old[0] !== newSlug) window.scrollTo(0, 0)
}), { immediate: true })

// The route only knows it's "User Guide"; the tab should say which topic.
// flush 'post' so this lands after the router's own title hook, which also
// re-runs on a language switch. fullPath is in the list because a jump to a
// heading (or Back from one) is a navigation too: the hook resets the title
// while the topic stays the same, so watching the topic alone left the tab
// saying "User Guide".
const { locale } = useI18n()
watch([topic, locale, () => route.fullPath], ([t]) => {
  if (t) setPageTitle(t.title)
}, { immediate: true, flush: 'post' })
</script>

<template>
  <div class="gt-wrap" v-if="topic">
    <div class="gt-top">
      <router-link to="/guide" class="btn btn-ghost btn-sm">{{ $msg('← Guide') }}</router-link>
      <div class="gt-top-actions">
        <ThemeToggle compact />
        <LocaleSwitcher />
      </div>
    </div>

    <div class="gt-shell">
      <nav class="gt-sidebar">
        <router-link to="/guide" class="gt-home-link">{{ $msg('User Guide') }}</router-link>
        <template v-for="section in sections" :key="section.label">
          <div class="gt-group-label">{{ section.label }}</div>
          <ul class="gt-group-list">
            <li v-for="t in section.topics" :key="t.slug">
              <router-link
                :to="`/guide/${t.slug}`"
                :class="['gt-nav-link', { 'is-active': t.slug === slug }]"
              >{{ t.title }}</router-link>
            </li>
          </ul>
        </template>
      </nav>

      <article class="gt-body">
        <LoadError v-if="loadFailed" @retry="reloadPage" />
        <MarkdownArticle v-else-if="md" :md="md" />

        <nav class="gt-pager">
          <router-link v-if="adjacent.prev" :to="`/guide/${adjacent.prev.slug}`" class="gt-pager-link gt-pager-prev">
            <span class="gt-pager-dir">{{ $msg('← Previous') }}</span>
            <span class="gt-pager-title">{{ adjacent.prev.title }}</span>
          </router-link>
          <span v-else></span>
          <router-link v-if="adjacent.next" :to="`/guide/${adjacent.next.slug}`" class="gt-pager-link gt-pager-next">
            <span class="gt-pager-dir">{{ $msg('Next →') }}</span>
            <span class="gt-pager-title">{{ adjacent.next.title }}</span>
          </router-link>
        </nav>
      </article>
    </div>
  </div>

  <div v-else class="gt-wrap gt-not-found">
    <p>{{ $msg('Topic not found.') }}</p>
    <router-link to="/guide" class="btn btn-primary">{{ $msg('Back to Guide') }}</router-link>
  </div>
</template>

<style scoped>
.gt-wrap {
  max-width: 1220px;
  margin: 0 auto;
  padding: 1.5rem 2rem 3rem;
}
.gt-top {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 1.25rem;
}
.gt-top-actions {
  margin-inline-start: auto;
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.gt-shell {
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
  gap: 2.5rem;
  align-items: flex-start;
}
.gt-sidebar {
  position: sticky;
  top: 1rem;
  font-family: var(--font-sans);
  font-size: 12.5px;
  max-height: calc(100vh - 2rem);
  overflow-y: auto;
  padding-inline-end: 0.5rem;
}
.gt-home-link {
  display: block;
  font-weight: 700;
  font-size: 14px;
  color: var(--fg);
  text-decoration: none;
  margin-bottom: 1rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--border);
}
.gt-home-link:hover { color: var(--cyan); }
.gt-group-label {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--fg-3);
  margin: 1rem 0 0.4rem;
}
.gt-group-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.gt-nav-link {
  display: block;
  padding: 0.25rem 0 0.25rem 0.75rem;
  color: var(--text-2);
  text-decoration: none;
  border-inline-start: 2px solid transparent;
  transition: color 0.1s, border-color 0.1s;
}
.gt-nav-link:hover { color: var(--text); }
.gt-nav-link.is-active {
  color: var(--cyan);
  border-inline-start-color: var(--cyan);
  font-weight: 600;
}

.gt-body { min-width: 0; }

.gt-pager {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
  margin-top: 3rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--border);
}
.gt-pager-link {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  text-decoration: none;
  padding: 0.75rem 1rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  transition: border-color 0.12s, box-shadow 0.12s;
  max-width: 50%;
}
.gt-pager-link:hover {
  border-color: var(--cyan);
  box-shadow: var(--shadow-sm);
}
.gt-pager-next { text-align: end; margin-inline-start: auto; }
.gt-pager-dir {
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 600;
  color: var(--fg-3);
}
.gt-pager-title {
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: 600;
  color: var(--cyan);
}

.gt-not-found {
  text-align: center;
  padding-top: 4rem;
  font-family: var(--font-sans);
  color: var(--fg-2);
}

@media (max-width: 860px) {
  .gt-shell {
    grid-template-columns: 1fr;
    gap: 0;
  }
  .gt-sidebar {
    position: sticky;
    top: 0;
    z-index: 5;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    padding: 0.75rem 0;
    margin: 0 -2rem 1.5rem;
    padding-inline: 2rem;
    max-height: none;
    overflow-x: auto;
    display: flex;
    gap: 0.75rem;
    align-items: center;
    flex-wrap: nowrap;
    white-space: nowrap;
  }
  .gt-home-link {
    margin: 0;
    padding: 0;
    border: none;
    font-size: 13px;
    flex-shrink: 0;
  }
  .gt-group-label { display: none; }
  .gt-group-list {
    display: flex;
    gap: 0.5rem;
    flex-shrink: 0;
  }
  .gt-nav-link {
    border: none;
    padding: 0.2rem 0.5rem;
    font-size: 12px;
    border-radius: var(--radius);
    white-space: nowrap;
  }
  .gt-nav-link.is-active {
    background: var(--surface);
    border: none;
  }
}
</style>
