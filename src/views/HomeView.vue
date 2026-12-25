<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import LocaleSwitcher from '@/components/LocaleSwitcher.vue'
import ThemeToggle from '@/components/ThemeToggle.vue'
import LogoMark from '@/components/LogoMark.vue'
import FlagAU from '@/components/FlagAU.vue'
import DemoMeet from '@/components/DemoMeet.vue'
import DivingGameLink from '@/components/DivingGameLink.vue'
import FeatureGallery from '@/components/FeatureGallery.vue'
import StoreBadges from '@/components/StoreBadges.vue'
import { CircleHelp, CirclePlay } from '@lucide/vue'
import { useSupportEmail } from '@/composables/useSupportEmail'

const router = useRouter()
const auth = useAuthStore()
const supportEmail = useSupportEmail()

// How many events are Live right now, for the strip under the hero. The
// red pill used to pulse on every visit, which told a club looking at the
// site for the first time that something was running when usually nothing
// was. Now it only turns red, and only pulses, when the public events list
// says so. Anonymous callers only ever get Live/Completed, non-rehearsal
// events there, so this is the same thing the scoreboard would show them.
const liveCount = ref(0)
const isLive = computed(() => liveCount.value > 0)

async function loadLiveCount() {
  try {
    const res = await fetch('/api/events?status=Live&limit=100', { credentials: 'same-origin' })
    const rows = res.ok ? await res.json() : []
    liveCount.value = Array.isArray(rows) ? rows.length : 0
  } catch {
    liveCount.value = 0
  }
}

onMounted(() => {
  if (auth.isLoggedIn) {
    router.push('/dashboard')
    return
  }
  loadLiveCount()
})
</script>

<template>
  <div class="lp">
    <!-- Top nav -->
    <nav class="nav">
      <div class="nav-in">
        <RouterLink to="/" class="brand">
          <LogoMark :size="28" />
          <span class="wm brand-wordmark">DIVING<span>HQ</span></span>
        </RouterLink>
        <div class="nav-right">
          <ThemeToggle compact />
          <RouterLink to="/guide" class="nav-help" :aria-label="$msg('Help &amp; user guide')" v-tip:bottom="$msg('Help &amp; user guide')"><CircleHelp /></RouterLink>
          <LocaleSwitcher />
          <RouterLink to="/login" class="btn btn-ghost btn-sm">{{ $t('home.hero.btn_sign_in') }}</RouterLink>
          <RouterLink to="/register" class="btn btn-primary btn-sm">{{ $t('home.hero.btn_create_account') }}</RouterLink>
        </div>
      </div>
    </nav>

    <!-- Hero -->
    <header class="hero">
      <div class="eyebrow">{{ $t('home.hero.mark') }}</div>
      <h1 class="hero-logo brand-wordmark">DIVING<span>HQ</span></h1>
      <p class="lede">{{ $t('home.hero.tagline') }}</p>
      <!-- Clubs are who we're talking to first (club-first rollout), so
           starting one is the primary action. Federations get a quieter
           link underneath, and the footer. -->
      <div class="hero-cta">
        <RouterLink to="/register" class="btn btn-primary btn-lg" data-testid="hero-start-club">{{ $t('home.hero.btn_start_club') }}</RouterLink>
        <DivingGameLink class="btn-lg" />
        <a class="btn btn-ghost btn-lg demo-link" href="#demo-meet">
          <CirclePlay :size="18" aria-hidden="true" /> {{ $t('home.demo.try') }}
        </a>
        <RouterLink to="/login" class="btn btn-ghost btn-lg">{{ $t('home.hero.btn_sign_in') }}</RouterLink>
        <RouterLink to="/scoreboard" class="btn btn-ghost btn-lg">{{ $t('home.hero.btn_scoreboard') }}</RouterLink>
        <RouterLink to="/judges" class="btn btn-ghost btn-lg">{{ $t('home.hero.btn_judge_analysis') }}</RouterLink>
      </div>
      <div class="hero-links">
        <a href="#features" class="hero-guide-link">{{ $t('home.features.explore') }}</a>
        <RouterLink to="/guide" class="hero-guide-link">{{ $t('home.hero.guide_link') }}</RouterLink>
        <RouterLink to="/register-org" class="hero-guide-link" data-testid="hero-federation">{{ $t('home.hero.federation_link') }}</RouterLink>
      </div>
      <StoreBadges class="hero-apps" />

      <DemoMeet />
    </header>

    <!-- Live strip: red and pulsing only while an event is actually Live. -->
    <div class="live-strip" data-testid="live-strip" :data-live="isLive ? 'yes' : 'no'">
      <span :class="['live-pill', { 'is-live': isLive }]">{{ isLive ? $t('home.live_strip.pill') : $t('home.live_strip.pill_idle') }}</span>
      <span class="live-text">{{ isLive ? $t('home.live_strip.text_live') : $t('home.live_strip.text') }}</span>
      <RouterLink to="/scoreboard" class="btn btn-ghost btn-sm">{{ isLive ? $t('home.live_strip.watch') : $t('home.live_strip.browse') }}</RouterLink>
    </div>

    <!-- For clubs: the three steps from nothing to a first meet, and the
         promise that matters most to a club starting before its federation. -->
    <section class="section clubs" data-testid="for-clubs">
      <div class="section-label">{{ $t('home.clubs.section_label') }}</div>
      <div class="how-steps clubs-steps">
        <div class="how-step">
          <div class="step-num">01</div>
          <div class="step-title">{{ $t('home.clubs.step1_title') }}</div>
          <div class="step-desc">{{ $t('home.clubs.step1_desc') }}</div>
        </div>
        <div class="how-step">
          <div class="step-num">02</div>
          <div class="step-title">{{ $t('home.clubs.step2_title') }}</div>
          <div class="step-desc">{{ $t('home.clubs.step2_desc') }}</div>
        </div>
        <div class="how-step">
          <div class="step-num">03</div>
          <div class="step-title">{{ $t('home.clubs.step3_title') }}</div>
          <div class="step-desc">{{ $t('home.clubs.step3_desc') }}</div>
        </div>
      </div>
      <p class="clubs-note">{{ $t('home.clubs.note') }}</p>
      <div class="clubs-cta">
        <RouterLink to="/register" class="btn btn-primary">{{ $t('home.hero.btn_start_club') }}</RouterLink>
        <RouterLink to="/guide/quick-start" class="btn btn-ghost">{{ $t('guide.next.bookmark_quickstart') }}</RouterLink>
      </div>
    </section>

    <!-- How it works -->
    <section class="section how">
      <div class="section-label">{{ $t('home.how.section_label') }}</div>
      <div class="how-steps">
        <div class="how-step">
          <div class="step-num">01</div>
          <div class="step-title">{{ $t('home.how.step01_title') }}</div>
          <div class="step-desc">{{ $t('home.how.step01_desc') }}</div>
        </div>
        <div class="how-step">
          <div class="step-num">02</div>
          <div class="step-title">{{ $t('home.how.step02_title') }}</div>
          <div class="step-desc">{{ $t('home.how.step02_desc') }}</div>
        </div>
        <div class="how-step">
          <div class="step-num">03</div>
          <div class="step-title">{{ $t('home.how.step03_title') }}</div>
          <div class="step-desc">{{ $t('home.how.step03_desc') }}</div>
        </div>
        <div class="how-step">
          <div class="step-num">04</div>
          <div class="step-title">{{ $t('home.how.step04_title') }}</div>
          <div class="step-desc">{{ $t('home.how.step04_desc') }}</div>
        </div>
      </div>
    </section>

    <FeatureGallery class="section" />

    <!-- Footer -->
    <footer class="site-footer">
      <div class="footer-in">
        <RouterLink to="/" class="brand">
          <LogoMark :size="24" />
          <span class="wm brand-wordmark">DIVING<span>HQ</span></span>
        </RouterLink>
        <div class="footer-links">
          <RouterLink to="/login">{{ $t('home.footer.sign_in') }}</RouterLink>
          <RouterLink to="/register">{{ $t('home.footer.register') }}</RouterLink>
          <RouterLink to="/register-org" data-testid="footer-federation">{{ $t('home.footer.register_federation') }}</RouterLink>
          <RouterLink to="/scoreboard">{{ $t('home.footer.scoreboard') }}</RouterLink>
          <RouterLink to="/guide">{{ $t('home.footer.user_guide') }}</RouterLink>
          <RouterLink to="/privacy">{{ $t('legal.privacy_title') }}</RouterLink>
          <RouterLink to="/terms">{{ $t('legal.terms_title') }}</RouterLink>
          <a v-if="supportEmail" :href="`mailto:${supportEmail}`" data-testid="home-contact">{{ $t('legal.contact') }}</a>
          <a href="https://github.com/JediBrooker/DivingHQ/issues/new?labels=bug&amp;title=Bug%3A%20"
             target="_blank" rel="noopener" class="footer-bug">{{ $t('home.footer.report_bug') }}</a>
        </div>
      </div>
      <p class="footer-made" data-testid="footer-made-in-australia">{{ $t('home.footer.made_in_australia') }} <FlagAU /></p>
    </footer>
  </div>
</template>

<style scoped>
.lp { min-height: 100dvh; background: var(--bg); }

/* ── Top nav ── */
.nav {
  position: sticky; top: 0; z-index: 50;
  /* The public landing page has no AppShell to clear a device's status area. */
  padding-top: env(safe-area-inset-top, 0px);
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.nav-in {
  max-width: 1200px; margin: 0 auto;
  height: 60px; display: flex; align-items: center; justify-content: space-between;
  gap: 1rem;
  padding: 0 max(1.5rem, env(safe-area-inset-right, 0px)) 0 max(1.5rem, env(safe-area-inset-left, 0px));
}
.brand { display: flex; align-items: center; gap: 10px; text-decoration: none; }
.brand img { display: block; }
.brand .wm { font-size: 18px; font-weight: 700; letter-spacing: -0.01em; color: var(--fg); }
.brand .wm span { color: var(--accent); }
.nav-right { display: flex; align-items: center; gap: 0.6rem; }
.nav-help {
  width: 34px; height: 34px; display: inline-grid; place-items: center;
  border-radius: var(--radius); border: 1px solid var(--border);
  background: var(--surface); color: var(--fg-2);
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.nav-help:hover { background: var(--surface-hover); color: var(--fg); }
.nav-help :deep(svg) { width: 18px; height: 18px; }
@media (max-width: 640px) {
  /* Nav CTAs are redundant with the hero CTAs on small screens, so
     drop them here so the brand + theme + locale never overflow. */
  .nav-right .btn { display: none; }
  .hero-cta .btn { white-space: normal; }
}
@media (max-width: 440px) {
  /* Keep the full native language menu behind its current flag. */
  .nav-in, .nav-right { gap: .4rem; }
  .nav-right :deep(.locale-select) { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; }
  .nav-right :deep(.locale-switcher:focus-within) { outline: 2px solid var(--border-focus); }
}

/* ── Hero ── */
.hero {
  max-width: 1200px; margin: 0 auto;
  padding: 4.5rem 1.5rem 3rem;
  text-align: center;
}
.eyebrow {
  font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
  color: var(--accent); margin-bottom: 1rem;
}
.hero-logo {
  font-family: var(--font-sans);
  font-size: clamp(44px, 9vw, 84px);
  font-weight: 700; font-style: normal;
  letter-spacing: -0.03em; line-height: 1;
  color: var(--fg); margin: 0 0 1.25rem;
}
.hero-logo span { color: var(--accent); }
.lede {
  font-size: clamp(15px, 2vw, 18px); line-height: 1.6;
  color: var(--fg-2); max-width: 620px; margin: 0 auto 2rem;
}
.hero-cta { display: flex; gap: 0.7rem; flex-wrap: wrap; justify-content: center; }
.btn-lg { padding: 0.7rem 1.4rem; font-size: 14px; }
@media (max-width: 480px) {
  .hero-cta:has(.game-link) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .hero-cta:has(.game-link) .btn { padding-inline: 0.5rem; overflow-wrap: anywhere; }
  .hero-cta:has(.game-link) .btn-primary, .hero-cta .game-link { grid-column: 1 / -1; }
}
.hero-links {
  display: flex; flex-wrap: wrap; justify-content: center; gap: 0.25rem 1.5rem;
  margin-top: 1.25rem;
}
.hero-guide-link {
  display: inline-block;
  font-size: 13px; color: var(--fg-2); text-decoration: none;
  border-bottom: 1px dashed transparent; transition: color var(--dur) var(--ease), border-color var(--dur) var(--ease);
}
.hero-guide-link:hover { color: var(--accent); border-bottom-color: var(--accent); }
.hero-apps { margin-top: 1.5rem; }

.demo-link { color: var(--accent); border-color: var(--accent); white-space: normal; }

/* ── Live strip ── */
.live-strip {
  background: var(--surface-2);
  border-top: 1px solid var(--border); border-bottom: 1px solid var(--border);
  padding: 0.9rem 1.5rem;
  display: flex; align-items: center; justify-content: center; gap: 1rem; flex-wrap: wrap;
}
.live-pill {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 11.5px; font-weight: 600;
  padding: 0.2rem 0.6rem; border-radius: var(--radius-pill);
  background: var(--accent-soft); color: var(--accent);
}
.live-pill::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.live-pill.is-live { background: var(--danger-bg); color: var(--danger-fg); }
.live-pill.is-live::before { background: var(--danger-solid); animation: pulse-red 2s infinite; }
@keyframes pulse-red { 0%,100% { opacity: 1; } 50% { opacity: 0.4; } }
@media (prefers-reduced-motion: reduce) {
  .live-pill.is-live::before { animation: none; }
}
.live-text { font-size: 14px; font-weight: 500; color: var(--fg-2); }

/* ── Sections ── */
.section { max-width: 1200px; margin: 0 auto; padding: 4.5rem 1.5rem; }
.section-label {
  font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
  color: var(--accent); text-align: center; margin-bottom: 2.5rem;
}
/* ── For clubs ── */
.clubs { max-width: 1000px; padding-bottom: 1.5rem; }
.how-steps.clubs-steps { grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); }
.clubs-note {
  max-width: 680px; margin: 2rem auto 0; text-align: center;
  font-size: 14px; line-height: 1.6; color: var(--fg-2);
}
.clubs-cta { display: flex; gap: 0.7rem; flex-wrap: wrap; justify-content: center; margin-top: 1.5rem; }

/* ── How it works ── */
.how { max-width: 1000px; }
.how-steps { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 1.5rem; }
.how-step { display: flex; flex-direction: column; }
.step-num {
  width: 38px; height: 38px; border-radius: var(--radius);
  background: var(--accent-soft); color: var(--accent);
  font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-size: 15px; font-weight: 500;
  display: grid; place-items: center; margin-bottom: 0.9rem;
}
.step-title { font-size: 15px; font-weight: 600; color: var(--fg); margin-bottom: 0.4rem; }
.step-desc { font-size: 13px; color: var(--fg-2); line-height: 1.6; }

/* ── Footer ── */
.site-footer { border-top: 1px solid var(--border); padding: 2rem 1.5rem; background: var(--surface); }
.footer-in {
  max-width: 1200px; margin: 0 auto;
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 1rem;
}
.footer-links { display: flex; gap: 1.25rem; flex-wrap: wrap; }
.footer-links a {
  font-size: 13px; font-weight: 500; color: var(--fg-2); text-decoration: none;
  transition: color var(--dur) var(--ease);
}
.footer-links a:hover { color: var(--accent); }
.footer-made { max-width: 1200px; margin: 1.25rem auto 0; font-size: 12px; color: var(--fg-3); text-align: center; }

@media (max-width: 720px) {
  .nav-in { padding: 0 1rem; }
  .hero { padding: 3rem 1rem 2rem; }
  .section { padding: 3rem 1rem; }
}
</style>
