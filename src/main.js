import { isNativeApp, installNativeLifecycle } from './lib/native-platform'
import { pauseNativeSockets, resumeNativeSockets } from './composables/useSocket'
import { uiText } from './lib/copy.js'
import { createApp, defineAsyncComponent } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import i18n, { initI18n } from './i18n'
import { tipDirective } from './directives/tip'
import { useUiStore } from './stores/ui'
import { useAuthStore } from './stores/auth'
import { useFeaturesStore } from './stores/features'
import { installStaleChunkRecovery } from './lib/staleChunk'
// Global styles. Imported here (not via <link> in index.html) so Vite
// content-hashes the output filename. Any edit to app.css produces a
// new hashed URL, so browser + service-worker caches stay transparent
// instead of something we have to manually bust.
import './styles/app.css'
import './styles/lb-modal.css'

const app = createApp(App)
app.use(createPinia())
// Bind the persisted colour theme as the runtime source of truth.
// index.html's inline script already applied data-theme pre-paint,
// this just instantiates the store so later toggles stay in sync.
useUiStore().applyTheme()
// The router goes in further down, once auth and the feature flags have
// loaded. Installing it starts the first navigation straight away, and
// doing that here ran the guard with user=null and every flag off: a
// signed-in reload of /inbox went /inbox -> /login?next= -> /inbox,
// flashed the login screen, fetched its chunk for nothing and left
// /login in history for Back to land on.
//
// A tab left open over a deploy asks for chunks that are gone. Reload it
// once onto the new build rather than let the click silently do nothing.
installStaleChunkRecovery(router)
app.use(i18n)
app.config.globalProperties.$msg = uiText
// v-tip: instant tooltip replacement for `title=`. See
// src/directives/tip.js for the rationale (native title has a
// ~500ms browser delay, this swaps it for a CSS-only ::after that
// renders on the first hover frame). Migration patterns:
//   title="static"  →  v-tip="'static'"
//   :title="expr"   →  v-tip="expr"
app.directive('tip', tipDirective)
// The sign-up consent line. Global so the two registration forms each carry
// it as one <LegalConsent /> line, with no import to keep in sync. Async so
// it rides in the register chunks and not the entry, which is near its
// size budget (scripts/bundle-size-baseline.json).
app.component('LegalConsent', defineAsyncComponent(() => import('./components/LegalConsent.vue')))

// Await two things before mounting:
//   * initI18n:  the detected locale's chunk, so non-English users
//                never see a English flash on first paint (`en` is
//                bundled synchronously and resolves immediately).
//   * fetchMe:   rehydrate the signed-in identity from the httpOnly
//                session cookie. The JWT is no longer in JS-readable
//                storage, so without this probe the router guard would
//                treat a logged-in user's deep link as anonymous and
//                bounce them to /login on every reload.
//   * features:  which product areas this deployment has switched on.
//                Must land BEFORE the first navigation, or the guard on
//                /payments and /classes would wave through a deep link
//                to a screen we've turned off.
// All three are best-effort and never reject, so a failure can't block boot.
// Once both the locale and the identity are in, a signed-in user whose
// account has a language gets it here, before first paint.
Promise.all([
  initI18n(),
  useAuthStore().fetchMe(),
  useFeaturesStore().load(),
]).then(() => useAuthStore().adoptAccountLocale())
  .catch(() => {})
  .finally(() => {
    app.use(router)
    app.mount('#app')
    if (isNativeApp()) {
      window.addEventListener('dhq:native-session-expired', async ({ detail: userId }) => {
        const auth = useAuthStore()
        if (auth.user?.id !== userId) return
        await auth.fetchMe()
        if (!auth.isLoggedIn) router.replace('/login')
      })
    }
    router.isReady().then(() => installNativeLifecycle(router, {
      pauseSockets: pauseNativeSockets, resumeSockets: resumeNativeSockets,
    })).catch(() => {})
  })

// Register the service worker only in production builds, FYI the Vite
// dev server's HMR conflicts with cached assets otherwise. Skips
// silently in older Safari / in-app webviews that don't support
// service workers.
if (!isNativeApp() && 'serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    // Non-fatal, the app still works fine without offline support.
  })
}
