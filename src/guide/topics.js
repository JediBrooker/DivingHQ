import { uiText } from '../lib/copy.js'
// Topic metadata stays in this file and loads with the view, so the sidebar,
// the pager and "Topic not found." don't wait on anything. The markdown for
// each topic is its own lazy chunk (loadTopicMarkdown below): all of them used to
// be bundled into GuideTopicView, ~300 KB of text to read any one of them.
//
// lib/spa-shell.js and two tests read this file as plain text, pulling the
// slug and feature fields out with a regex, so keep each topic's object on
// one line (and don't write that shape in a comment here either, the regex
// can't tell).
export const GUIDE_SECTIONS = [
  {
    get label() { return uiText('Start here') },
    topics: [
      { slug: 'quick-start', get title() { return uiText('Quick Start') } },
      { slug: 'features', get title() { return uiText('Features') } },
    ],
  },
  {
    get label() { return uiText('Parents') },
    topics: [
      { slug: 'junior-divers', get title() { return uiText('Junior Divers (under 13)') } },
    ],
  },
  {
    get label() { return uiText('Meet managers') },
    topics: [
      { slug: 'setting-up-a-meet', get title() { return uiText('Setting Up a Meet') } },
      { slug: 'session-scheduler', get title() { return uiText('Session Scheduler') } },
      { slug: 'running-a-meet', get title() { return uiText('Running a Meet') } },
      { slug: 'keyboard-shortcuts', get title() { return uiText('Keyboard Shortcuts') } },
      { slug: 'offline-competitions', get title() { return uiText('Offline Competitions') } },
    ],
  },
  {
    get label() { return uiText('Officials, divers, spectators') },
    topics: [
      { slug: 'judging', get title() { return uiText('Judging') } },
      { slug: 'diver-portal', get title() { return uiText('Diver Portal') } },
      { slug: 'scoreboard', get title() { return uiText('Scoreboard') } },
    ],
  },
  {
    get label() { return uiText('Payments & classes') },
    topics: [
      { slug: 'payments', feature: 'payments', get title() { return uiText('Payments') } },
      { slug: 'classes', feature: 'classes', get title() { return uiText('Classes') } },
    ],
  },
  {
    get label() { return uiText('Administration') },
    topics: [
      { slug: 'roles-and-permissions', get title() { return uiText('Roles & Permissions') } },
      { slug: 'admin-tasks', get title() { return uiText('Admin Tasks') } },
      { slug: 'languages', get title() { return uiText('Languages & Translation') } },
    ],
  },
  {
    get label() { return uiText('Reference') },
    topics: [
      { slug: 'venue-integration', get title() { return uiText('Venue Integration') } },
      { slug: 'faq', get title() { return uiText('FAQ & Troubleshooting') } },
    ],
  },
]

// A topic with a `feature` only exists while that kill switch is on
// (src/stores/features). `isOn` is the store's enabled(); leave it out and
// every topic counts, which is what a caller without the store wants.
// Sections whose topics all drop out go with them, so there's no empty
// "Payments & classes" header in the sidebar.
export function visibleSections(isOn = () => true) {
  return GUIDE_SECTIONS
    .map(s => ({ ...s, topics: s.topics.filter(t => !t.feature || isOn(t.feature)) }))
    .filter(s => s.topics.length)
}

function visibleTopics(isOn) {
  return visibleSections(isOn).flatMap(s => s.topics)
}

export function getTopicBySlug(slug, isOn) {
  return visibleTopics(isOn).find(t => t.slug === slug) ?? null
}

export function getAdjacentTopics(slug, isOn) {
  const all = visibleTopics(isOn)
  const idx = all.findIndex(t => t.slug === slug)
  return {
    prev: idx > 0 ? all[idx - 1] : null,
    next: idx >= 0 && idx < all.length - 1 ? all[idx + 1] : null,
  }
}

const CONTENT = import.meta.glob('./content/*.md', { query: '?raw', import: 'default' })

// Resolves to the topic's markdown, or null for a slug with no content file.
export function loadTopicMarkdown(slug) {
  const load = CONTENT[`./content/${slug}.md`]
  return load ? load() : Promise.resolve(null)
}
