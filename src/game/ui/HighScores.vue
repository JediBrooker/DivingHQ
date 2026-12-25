<script setup>
// The player chooses when to post. Browsing the board sends only the event.
import { computed, onUnmounted, ref, watch } from 'vue'
import { ArrowLeft, Trophy, X } from '@lucide/vue'
import { sharedRanks } from '@/lib/standings.js'
import { events } from '../lists.js'
import { scoreName } from '../scoreName.js'

const props = defineProps({ initial: String, finalEvent: String, entry: Object, posted: Object })
const emit = defineEmits(['back', 'close', 'posted'])
const event = ref(props.initial)
const initials = ref('')
const named = ref(false)
const fullName = ref('')
const name = computed(() => scoreName(fullName.value))
const scores = ref([])
const ranked = computed(() => sharedRanks(scores.value))
const ownFinal = computed(() => props.finalEvent === event.value && props.entry)
const publicTag = computed(() => ownFinal.value && props.posted)
const loading = ref(false)
const sending = ref(false)
const error = ref(false)
const valid = computed(() => (named.value ? !!name.value : /^[A-Z]{3}$/.test(initials.value)))
const label = (row) => row.fullName ?? row.initials
const rowKey = (row) => (row.fullName ? 'name:' + row.fullName : row.initials)
const points = (n) => (n / 100).toFixed(2)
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
  if (sending.value || (post && (!ownFinal.value || publicTag.value || !valid.value))) return
  request?.abort()
  request = new AbortController()
  const { signal } = request
  error.value = false
  loading.value = !post
  sending.value = post
  if (!post) scores.value = []
  const tag = named.value ? { fullName: name.value } : { initials: initials.value }
  try {
    const res = await fetch('/api/game/high-scores/' + event.value, {
      signal,
      credentials: 'omit',
      ...(post
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...ownFinal.value, ...tag }),
          }
        : {}),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    /** @type {import('@/types').GameHighScores} */
    const data = await res.json()
    if (signal.aborted) return
    scores.value = data.scores
    if (post) emit('posted', { ...tag, improved: data.posted })
  } catch {
    if (!signal.aborted) error.value = true
  } finally {
    if (!signal.aborted) loading.value = sending.value = false
  }
}
watch(event, () => load(), { immediate: true })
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
        @click="event = id"
      >
        {{ $t(id[0] === 'w' ? 'records.women' : 'records.men') }} · {{ option.height }} m
      </button>
    </div>
    <div v-if="ownFinal" class="personal">
      <div class="result">
        <b>{{ $msg('Final') }}</b>
        <strong dir="ltr">{{ points(ownFinal.total) }}</strong>
      </div>
      <p v-if="publicTag" role="status">
        <bdi>{{ label(publicTag) }}</bdi> · {{ $t(publicTag.improved ? 'game.posted' : 'game.bestKept') }}
      </p>
      <form v-else @submit.prevent="load(true)">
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
            data-testid="name-mode"
            class="btn btn-ghost"
            :aria-pressed="named"
            :disabled="sending"
            @click="named = true"
          >
            {{ $msg('Full name') }}
          </button>
        </div>
        <p id="tag-policy">{{ $t('game.publicTag') }}</p>
        <div class="tag" :class="{ named }">
          <input
            v-if="named"
            v-model="fullName"
            data-testid="full-name"
            class="input"
            :aria-label="$msg('Full name')"
            :placeholder="$msg('Full name')"
            aria-describedby="tag-policy"
            maxlength="64"
            dir="auto"
            autocapitalize="words"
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
          <button
            data-testid="post-score"
            type="submit"
            class="btn btn-primary"
            :disabled="!valid || sending"
          >
            {{ $t(sending ? 'common.saving' : 'game.postScore') }}
          </button>
        </div>
      </form>
    </div>
    <div v-if="error" role="alert">
      {{ $t('common.load_failed') }}
      <button class="btn btn-ghost" @click="load()">{{ $t('common.retry') }}</button>
    </div>
    <div class="scores">
      <div class="line labels">
        <span>#</span><span>{{ $msg('Diver') }}</span
        ><span>{{ $msg('Score') }}</span>
      </div>
      <p v-if="loading" role="status">{{ $t('common.loading') }}</p>
      <p v-else-if="!scores.length && !error">{{ $t('game.noScores') }}</p>
      <div
        v-for="(row, i) in scores"
        :key="rowKey(row)"
        data-testid="score-row"
        class="line score"
        :class="{ first: ranked[i] === 1, mine: publicTag && rowKey(publicTag) === rowKey(row) }"
      >
        <span data-testid="score-rank">{{ ranked[i] }}</span>
        <b dir="auto" :class="{ name: row.fullName }">{{ label(row) }}</b
        ><strong dir="ltr">{{ points(row.total) }}</strong>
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
  grid-template-columns: 12% minmax(0, 1fr) minmax(92px, 21%);
  column-gap: 6px;
  padding: 10px 14px;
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
    700 20px ui-monospace,
    monospace;
}
.line :last-child {
  justify-self: end;
}
.score b {
  letter-spacing: 0.22em;
  justify-self: start;
}
.first {
  color: #ffdc84;
}
.mine {
  background: var(--pool-panel);
  box-shadow: inset 3px 0 var(--pool-action);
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
    padding: 10px 4px;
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
