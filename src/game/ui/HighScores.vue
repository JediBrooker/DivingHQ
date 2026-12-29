<script setup>
// All three public boards are anonymous. Only posting or managing a score
// sends this browser's event-specific removal key, never a member session.
import { computed, onUnmounted, ref, watch } from 'vue'
import { ArrowLeft, Flag, Trash2, Trophy, X } from '@lucide/vue'
import { sharedRanks } from '@/lib/standings.js'
import { events } from '../lists.js'
import { scoreName } from '../scoreName.js'

const props = defineProps({ initial: String, finalEvent: String, finalTotal: Number, entry: Object, posted: Object })
const emit = defineEmits(['back', 'close', 'posted', 'select'])
const event = ref(props.initial)
const period = ref('all')
const mine = ref(false)
const initials = ref('')
const named = ref(false)
const nickname = ref('')
const tag = computed(() => scoreName(named.value ? nickname.value : initials.value, !named.value))
const scores = ref([])
const ranked = computed(() => sharedRanks(scores.value))
const ownFinal = computed(() => props.finalEvent === event.value && props.entry)
const justPosted = ref(false)
const showTotal = computed(() => props.finalEvent === event.value && props.finalTotal != null)
const loading = ref(false)
const sending = ref(false)
const error = ref('')
const notice = ref('')
const confirmId = ref('')
const key = ref('')
const label = (row) => row.nickname ?? row.initials
const points = (n) => (n / 100).toFixed(2)
const path = computed(() => '/api/game/high-scores/' + event.value)
const storageKey = computed(() => 'divinghq.game.removal.' + event.value)
function readKey() {
  try {
    const saved = localStorage.getItem(storageKey.value)
    return /^[0-9a-f]{64}$/.test(saved) ? saved : ''
  } catch {
    return ''
  }
}
function ensureKey() {
  key.value = readKey()
  if (key.value) return true
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    const value = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    localStorage.setItem(storageKey.value, value)
    key.value = value
    return true
  } catch {
    // Do not let a player publish a score they cannot later remove.
    error.value = 'game.noSave'
    return false
  }
}
function typeTag(e) {
  initials.value = e.target.value
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 3)
  e.target.value = initials.value
}

let request
onUnmounted(() => request?.abort())
async function load(post = false) {
  if (sending.value || (post && (!ownFinal.value || props.posted || !tag.value || !ensureKey()))) return
  request?.abort()
  request = new AbortController()
  const { signal } = request
  error.value = notice.value = confirmId.value = ''
  loading.value = !post
  sending.value = post
  if (!post) scores.value = []
  const body = post
    ? { ...ownFinal.value, [named.value ? 'nickname' : 'initials']: tag.value, removalKey: key.value }
    : mine.value
      ? { removalKey: key.value }
      : null
  const suffix = mine.value ? '/mine' : period.value === 'all' ? '' : '?period=' + period.value
  try {
    const res = await fetch(path.value + suffix, {
      signal,
      credentials: 'omit',
      ...(body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    })
    if (!res.ok) throw new Error('score request')
    /** @type {import('@/types').GameHighScores} */
    const data = await res.json()
    if (signal.aborted) return
    scores.value = data.scores
    if (post) {
      justPosted.value = true
      emit('posted', { improved: data.posted })
    }
  } catch {
    if (!signal.aborted) error.value = 'common.load_failed'
  } finally {
    if (!signal.aborted) loading.value = sending.value = false
  }
}
function showPeriod(p) {
  period.value = p
  mine.value = false
}
function toggleConfirm(id) {
  confirmId.value = confirmId.value === id ? '' : id
  notice.value = ''
}
async function act(id) {
  if (sending.value || confirmId.value !== id) return
  sending.value = true
  error.value = notice.value = ''
  try {
    const res = await fetch(path.value + '/' + id + (mine.value ? '' : '/report'), {
      method: mine.value ? 'DELETE' : 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mine.value ? { removalKey: key.value } : {}),
    })
    if (!res.ok) throw new Error('score action')
    if (mine.value) {
      scores.value = scores.value.filter((row) => row.id !== id)
      justPosted.value = false
    }
    notice.value = mine.value ? 'removed' : 'reported'
    confirmId.value = ''
  } catch {
    error.value = 'common.load_failed'
  } finally {
    sending.value = false
  }
}
watch(
  event,
  () => {
    key.value = readKey()
    mine.value = false
  },
  { immediate: true },
)
watch([event, period, mine], () => load(), { immediate: true })
</script>

<template>
  <section class="arcade">
    <header>
      <button
        data-testid="back-to-event"
        class="btn btn-ghost"
        :aria-label="$msg('Competition')"
        v-tip:bottom.fixed="$msg('Competition')"
        @click="emit('back')"
      >
        <ArrowLeft :size="18" />
      </button>
      <h2><Trophy :size="23" />{{ $t('game.highScores') }}</h2>
      <button
        class="btn btn-ghost"
        :aria-label="$t('common.close')"
        v-tip:bottom.fixed="$t('common.close')"
        @click="emit('close')"
      >
        <X :size="18" />
      </button>
    </header>
    <div class="events">
      <button
        v-for="(option, id) in events"
        :key="id"
        class="btn btn-ghost"
        :data-testid="'board-' + id"
        :aria-pressed="id === event"
        :disabled="sending"
        @click="event = id; emit('select', id)"
      >
        {{ $t(id[0] === 'w' ? 'records.women' : 'records.men') }} · {{ option.height }} m
      </button>
    </div>
    <div class="periods">
      <button
        v-for="p in ['all', 'monthly', 'weekly']"
        :key="p"
        :data-testid="'period-' + p"
        class="btn"
        :aria-pressed="!mine && period === p"
        :disabled="sending"
        @click="showPeriod(p)"
      >
        {{ $t(`game.${p}`) }}
      </button>
    </div>
    <p v-if="!mine && period !== 'all'" class="period-info">{{ $t('game.utc') }}</p>
    <div v-if="!mine && (showTotal || (ownFinal && (!posted || justPosted)))" class="personal">
      <div class="result">
        <b>{{ $msg('Final') }}</b>
        <strong data-testid="final-total" dir="ltr">{{ points(finalTotal ?? ownFinal.total) }}</strong>
      </div>
      <p v-if="posted && justPosted" role="status">{{ $t(posted.improved ? 'game.posted' : 'game.bestKept') }}</p>
      <form v-else-if="ownFinal && !posted" @submit.prevent="load(true)">
        <div class="identity-choice">
          <button
            type="button"
            class="btn btn-ghost"
            :aria-pressed="!named"
            :disabled="sending"
            @click="named = false"
          >
            {{ $t('game.initials') }}
          </button>
          <button
            type="button"
            data-testid="nickname-mode"
            class="btn btn-ghost"
            :aria-pressed="named"
            :disabled="sending"
            @click="named = true"
          >
            {{ $t('game.nickname') }}
          </button>
        </div>
        <p id="tag-policy">{{ $t('game.publicTag') }}</p>
        <div class="tag" :class="{ named }">
          <input
            v-if="named"
            v-model="nickname"
            data-testid="nickname"
            class="input"
            :aria-label="$t('game.nickname')"
            :placeholder="$t('game.nickname')"
            aria-describedby="tag-policy tag-rule"
            maxlength="16"
            dir="auto"
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            :disabled="sending"
          />
          <input
            v-else
            data-testid="initials"
            class="input"
            :value="initials"
            :aria-label="$t('game.initials')"
            aria-describedby="tag-policy"
            maxlength="3"
            placeholder="···"
            dir="ltr"
            autocapitalize="characters"
            autocomplete="off"
            spellcheck="false"
            :disabled="sending"
            @input="typeTag"
          />
          <button data-testid="post-score" type="submit" class="btn btn-primary" :disabled="!tag || sending">
            {{ $t(sending ? 'common.saving' : 'game.postScore') }}
          </button>
        </div>
        <p v-if="named" id="tag-rule" class="tag-rule">{{ $t('game.tagRule') }}</p>
        <p v-if="!tag && (named ? nickname : initials.length === 3)" role="status">{{ $t('game.badTag') }}</p>
      </form>
    </div>
    <div v-if="error" role="alert">
      {{ $t(error) }}
      <button v-if="!confirmId" class="btn btn-ghost" @click="load()">{{ $t('common.retry') }}</button>
    </div>
    <button
      v-if="key"
      class="btn btn-ghost my-scores"
      :aria-pressed="mine"
      :disabled="sending"
      data-testid="my-scores"
      @click="mine = !mine"
    >
      {{ $t('game.mine') }}
    </button>
    <p v-if="notice" role="status">{{ $t(`game.${notice}`) }}</p>
    <div class="scores">
      <div class="line labels">
        <span>{{ mine ? '' : '#' }}</span><span>{{ $msg('Diver') }}</span
        ><span>{{ $msg('Score') }}</span>
      </div>
      <p v-if="loading" role="status">{{ $t('common.loading') }}</p>
      <p v-else-if="!scores.length && !error">{{ $t('game.noScores') }}</p>
      <div v-for="(row, i) in scores" :key="row.id" data-testid="score-row">
        <div class="line score" :class="{ first: !mine && ranked[i] === 1 }">
          <span data-testid="score-rank">{{ mine ? '' : ranked[i] }}</span>
          <b dir="auto" :class="{ name: row.nickname }">{{ label(row) }}</b>
          <strong dir="ltr">{{ points(row.total) }}</strong>
          <button
            class="row-action"
            :disabled="sending"
            :aria-expanded="confirmId === row.id"
            :data-testid="mine ? 'remove-score' : 'report-score'"
            :aria-label="(mine ? $t('common.delete') : $t('game.report')) + ' ' + label(row)"
            @click="toggleConfirm(row.id)"
          >
            <Trash2 v-if="mine" :size="17" /><Flag v-else :size="16" />
          </button>
        </div>
        <div v-if="confirmId === row.id" class="confirm">
          <span>{{ $t(mine ? 'game.removeConfirm' : 'game.reportConfirm') }}</span>
          <button class="btn btn-ghost" :disabled="sending" @click="confirmId = ''">
            {{ $t('common.cancel') }}
          </button>
          <button
            class="btn btn-primary"
            data-testid="confirm-score-action"
            :disabled="sending"
            @click="act(row.id)"
          >
            {{ mine ? $t('common.delete') : $t('game.report') }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.arcade {
  color: var(--pool-light);
  background: var(--pool-ink);
  padding: 20px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  overflow-wrap: anywhere;
}
header,
h2,
.tag,
.result {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
h2 {
  min-width: 0;
  color: var(--pool-cue);
  font-weight: 850;
  font-size: 24px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  margin: 0;
  overflow-wrap: anywhere;
}
header svg {
  flex-shrink: 0;
}
.arcade .btn-ghost {
  color: var(--pool-light);
  border-color: color-mix(in srgb, var(--pool-light) 25%, transparent);
  background: var(--pool-panel);
  padding: 9px;
}
.events {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
}
.events .btn,
.tag .btn {
  white-space: normal;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 14px;
}
.identity-choice .btn[aria-pressed='true'],
.events .btn[aria-pressed='true'],
.tag .btn {
  background: var(--pool-action);
  color: var(--pool-ink);
  border-color: transparent;
}
.personal {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  background: var(--pool-panel);
  border-radius: var(--radius-lg);
  padding: 14px;
}
.result strong {
  font-size: 24px;
  color: var(--pool-cue);
}
p {
  font-size: 14px;
  margin: 0;
  line-height: 1.45;
}
.identity-choice {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.identity-choice .btn {
  font-size: 14px;
  white-space: normal;
}
.tag.named .input {
  min-width: 0;
  width: 100%;
  flex: 1;
  letter-spacing: normal;
  text-align: start;
  font: 500 16px var(--font-sans);
  padding: 8px 12px;
}
.tag.named .btn {
  flex: 0 0 auto;
  max-width: 42%;
}
.score b.name {
  font: 650 17px var(--font-sans);
  letter-spacing: normal;
  overflow-wrap: anywhere;
  min-width: 0;
}
.tag {
  margin-top: 12px;
}
.tag .input {
  width: 114px;
  font: 800 23px monospace;
  text-align: center;
  letter-spacing: 0.25em;
  padding: 8px 4px 8px 10px;
  height: 46px;
  user-select: text;
  -webkit-user-select: text;
}
.tag .btn {
  flex: 1;
  min-height: 46px;
}
[role='alert'] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 14px;
}
.line {
  display: grid;
  align-items: center;
  grid-template-columns: 8% minmax(0, 1fr) minmax(73px, 20%) 40px;
  column-gap: 6px;
  padding: 4px 10px;
}
.labels {
  font-weight: 700;
  font-size: 13px;
  text-transform: uppercase;
  letter-spacing: 0.055em;
  color: var(--pool-action);
}
.score {
  border-top: 1px solid color-mix(in srgb, var(--pool-light) 15%, transparent);
  font:
    700 18px ui-monospace,
    monospace;
}
.line :nth-child(3) {
  justify-self: end;
}
.score b {
  letter-spacing: 0.22em;
  justify-self: start;
}
.first {
  color: #ffdc84;
}

.periods {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 4px;
  border-radius: 12px;
  background: var(--pool-panel);
}
.periods .btn,
.my-scores,
.confirm .btn {
  min-height: 40px;
  padding: 6px;
  white-space: normal;
}
.periods .btn {
  background: transparent;
  color: var(--pool-light);
}
.periods .btn[aria-pressed='true'],
.my-scores[aria-pressed='true'] {
  background: var(--pool-light);
  color: var(--pool-ink);
}
.period-info {
  text-align: center;
  font-size: 12px;
}
.tag-rule {
  padding-top: 6px;
  color: var(--pool-light);
  font-size: 13px;
}
.row-action {
  display: grid;
  place-items: center;
  min-height: 40px;
  background: none;
  color: var(--pool-light);
  border: 0;
  cursor: pointer;
  border-radius: 8px;
}
.row-action:hover,
.row-action[aria-expanded='true'] {
  background: var(--pool-panel);
  color: var(--pool-action);
}
.confirm {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
  padding: 12px;
  background: var(--pool-panel);
  border-radius: 12px;
}
.confirm span {
  flex: 1 1 160px;
  font-size: 14px;
}
.confirm .btn {
  padding-inline: 10px;
}
.arcade button:focus-visible {
  outline: 2px solid var(--pool-cue);
  outline-offset: 2px;
}
.scores p {
  padding: 26px 8px;
  text-align: center;
}
@media (max-width: 560px) {
  .arcade {
    padding: 14px;
    gap: 12px;
  }
  .events {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  h2 {
    font-size: 18px;
    text-align: center;
  }
  h2 svg {
    display: none;
  }
  .line {
    padding: 4px 0;
  }
  .tag.named {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }
  .tag.named .btn {
    max-width: 100%;
  }
  .tag {
    gap: 6px;
  }
  .tag .input {
    width: 92px;
    font-size: 19px;
  }
}
</style>
