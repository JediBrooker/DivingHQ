<script setup>
// Keep the home and dashboard links in step with the route guard.
import { Gamepad2 } from '@lucide/vue'
import { RouterLink } from 'vue-router'
import { useFeaturesStore } from '@/stores/features'

const features = useFeaturesStore()
</script>

<template>
  <RouterLink v-if="features.enabled('diving_game')" to="/game" class="btn game-link">
    <Gamepad2 :size="21" aria-hidden="true" />
    {{ $t('game.playGame') }}
  </RouterLink>
</template>

<style scoped>
.game-link {
  flex-shrink: 0;
  min-height: 44px;
  max-width: 100%;
  padding: 0.55rem 1.1rem;
  white-space: normal;
  text-align: center;
  font-weight: 700;
  color: var(--pool-ink);
  background: var(--pool-action);
  border-color: color-mix(in srgb, var(--pool-ink) 20%, var(--pool-action));
  box-shadow: inset 0 -2px color-mix(in srgb, var(--pool-ink) 18%, transparent);
}
.game-link svg { flex-shrink: 0; }
.game-link:hover { background: color-mix(in srgb, var(--pool-action) 80%, white); }
.game-link:active { box-shadow: none; }
</style>
