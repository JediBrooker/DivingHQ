<script setup>
// The "Marine CRM" redesign added a persistent sidebar + top-bar
// shell. It only wraps the authenticated routes that opt in via
// `meta.appShell` (migrated screen-by-screen); every other route
// still renders standalone with its own header.
import { computed, defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
// Public screens do not need the authenticated phone/tablet navigation bundle.
const TwoFactorDialog = defineAsyncComponent(() => import('@/components/TwoFactorDialog.vue'))
const AppShell = defineAsyncComponent(() => import('@/components/AppShell.vue'))
// Global maintenance-mode notice. Sits above every route so it shows on the
// dashboard and the standalone screens alike. Deliberately suppressed in the
// chromeless broadcast/overlay modes below, where any banner would bleed into
// a live scoreboard or stream.
import MaintenanceBanner from '@/components/MaintenanceBanner.vue'
// Global notification stack lives at the app root so it floats
// over every route. The component itself is auth-aware: anonymous
// tabs get nothing, signed-in tabs see banners once the push engine
// fires.
import NotificationCenter from '@/components/NotificationCenter.vue'
// Global notify snackbar, one instance for the whole SPA.
// Any view fires showSuccess / showError / showInfo / showUndo
// from the composable and this renders it. Used for async-action
// feedback (roster imported, score saved, …) and for destructive
// actions that need an Undo (withdraw diver, finalise event, …).
import UndoBar from '@/components/UndoBar.vue'
// Global confirm modal, single instance. Replaces native
// window.confirm() with a styled modal that can actually spell
// out consequences. Any view calls confirmAction() from
// @/composables/useConfirm and this renders the dialog.
import ConfirmModal from '@/components/ConfirmModal.vue'
// Cmd-K command palette. Single global instance, opens on
// ⌘K / Ctrl-K from anywhere, or via the useAppChannel
// openCommandPalette() helper for header buttons that want a
// click-to-open affordance instead.
import CommandPalette from '@/components/CommandPalette.vue'
// First-login per-role tour. The setup wizard onboards fresh
// org admins, so this fills the gap for the more common arrival
// path: a coach/judge/diver who just got handed an invite. Auto-starts
// on the first dashboard mount per role, replay it via Cmd-K.
import RoleTour from '@/components/RoleTour.vue'
// Keeps the offline outbox draining for the whole session rather than only
// while the Control Room happens to be rendered. No template of its own.
import { useOutboxSync } from '@/composables/useOutboxSync'
// Same function ScoreboardView uses to decide it is an overlay. This file
// used to keep its own copy of the magic strings, so adding a shape here
// and forgetting there (or the reverse) painted the CRM sidebar across a
// live broadcast. One answer, asked twice.
import { resolveOverlay } from '@/lib/overlayParts'

const route = useRoute()
const auth = useAuthStore()

useOutboxSync()
// The Scoreboard's broadcast/kiosk and stream-overlay modes are deliberately
// chromeless: no shell, and no maintenance banner either, since either would
// paint over a live scoreboard or broadcast.
// The Control Room's operator broadcast (/control?broadcast=1) is the
// same idea for the operator's own screen when it's also the projector.
const isChromeless = computed(() =>
  route.params.mode === 'broadcast'
  || resolveOverlay(route.query).active
  || (route.path === '/control' && route.query.broadcast === '1')
)
// Shell shows for signed-in users on opted-in routes, but never in the
// chromeless modes above.
const useShell = computed(() =>
  auth.isLoggedIn &&
  route.meta.appShell === true &&
  !isChromeless.value
)
</script>

<template>
  <MaintenanceBanner v-if="!isChromeless" />
  <TwoFactorDialog v-if="auth.user?.totp_required && route.path !== '/privacy'" required />
  <AppShell v-else-if="useShell">
    <RouterView />
  </AppShell>
  <RouterView v-else />
  <NotificationCenter />
  <UndoBar />
  <ConfirmModal />
  <CommandPalette />
  <RoleTour />
</template>
