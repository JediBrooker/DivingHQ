<script setup>
// Public policy, support and deletion information share one renderer so
// store links work for signed-out people who no longer have the app.
//
// The text is docs/privacy-policy.md and docs/terms-of-service.md, imported
// raw the same way the guide imports its topics. One source, so the policy in
// the repo and the one people agree to at sign-up can't drift apart.
//
// Translated policies are for reference. Readers can always open the English original.
import { ref, computed, watch, nextTick } from 'vue'
import { RouterLink } from 'vue-router'
import { useI18n } from 'vue-i18n'
import privacyMd from '../../docs/privacy-policy.md?raw'
import termsMd from '../../docs/terms-of-service.md?raw'
import supportMd from '../../docs/support.md?raw'
import deletionMd from '../../docs/account-deletion.md?raw'
import MarkdownArticle from '@/components/MarkdownArticle.vue'
import LogoMark from '@/components/LogoMark.vue'
import FlagAU from '@/components/FlagAU.vue'
import LocaleSwitcher from '@/components/LocaleSwitcher.vue'
import ThemeToggle from '@/components/ThemeToggle.vue'

const props = defineProps({
  doc: { type: String, required: true, validator: (v) => ['privacy', 'terms', 'support', 'deletion'].includes(v) },
})

const DOCS = { privacy: privacyMd, terms: termsMd, support: supportMd, deletion: deletionMd }

const { locale } = useI18n()
const original = ref(false)
watch([locale, () => props.doc], () => { original.value = false })

// MarkdownArticle swaps in this deployment's SUPPORT_EMAIL where the
// documents name the hosted inbox.
const md = computed(() => DOCS[props.doc] || '')

// The router has no scrollBehavior, so hopping between the two documents
// from the footer would otherwise land halfway down the new one.
watch(() => props.doc, () => nextTick(() => window.scrollTo(0, 0)))
</script>

<template>
  <div class="legal-wrap">
    <div class="legal-top">
      <RouterLink to="/" class="legal-brand">
        <LogoMark :size="24" />
        <span class="wm brand-wordmark">DIVING<span>HQ</span></span>
      </RouterLink>
      <div class="legal-top-actions">
        <ThemeToggle compact />
        <LocaleSwitcher />
      </div>
    </div>

    <p v-if="locale !== 'en'" class="legal-lang-note">{{ $msg('This translation is for convenience. The original English text applies.') }}
      <button class="btn btn-ghost btn-sm" @click="original = !original">
        {{ original ? $msg('Show translation') : $msg('Read original English') }}
      </button></p>

    <MarkdownArticle :md="md" :original="original" :lang="original ? 'en' : locale" :dir="original ? 'ltr' : undefined" />

    <footer class="legal-footer">
      <RouterLink to="/privacy" :class="{ 'is-current': doc === 'privacy' }">{{ $t('legal.privacy_title') }}</RouterLink>
      <RouterLink to="/terms" :class="{ 'is-current': doc === 'terms' }">{{ $t('legal.terms_title') }}</RouterLink>
      <RouterLink to="/guide">{{ $t('guide.title') }}</RouterLink>
      <RouterLink to="/support" :class="{ 'is-current': doc === 'support' }">{{ $t('legal.contact') }}</RouterLink>
      <RouterLink to="/delete-account" :class="{ 'is-current': doc === 'deletion' }">{{ $t('profile.delete.title') }}</RouterLink>
    </footer>
    <p class="legal-made" data-testid="legal-made-in-australia">{{ $t('home.footer.made_in_australia') }} <FlagAU /></p>
  </div>
</template>

<style scoped>
.legal-wrap {
  /* width: 100% because the sign-in and register views leave a flex,
     centred body rule behind (their :global(body) styles stay loaded
     after you navigate away), which would shrink-wrap this column. */
  width: 100%;
  max-width: 820px;
  margin: 0 auto;
  padding: calc(1.5rem + env(safe-area-inset-top, 0px))
    max(1.5rem, env(safe-area-inset-right, 0px))
    calc(3rem + env(safe-area-inset-bottom, 0px))
    max(1.5rem, env(safe-area-inset-left, 0px));
}
.legal-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 2rem;
}
.legal-brand { display: flex; align-items: center; gap: 10px; text-decoration: none; }
.legal-brand .wm { font-size: 17px; font-weight: 700; letter-spacing: -0.01em; color: var(--fg); }
.legal-brand .wm span { color: var(--accent); }
.legal-top-actions { display: flex; align-items: center; gap: 0.5rem; }
.legal-lang-note {
  margin: 0 0 1.5rem;
  padding: 0.6rem 0.85rem;
  font-size: 13px;
  color: var(--fg-2);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.legal-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.25rem;
  margin-top: 3rem;
  padding-top: 1.25rem;
  border-top: 1px solid var(--border);
}
.legal-footer a {
  font-size: 13px;
  font-weight: 500;
  color: var(--fg-2);
  text-decoration: none;
}
.legal-footer a:hover { color: var(--accent); }
.legal-footer a.is-current { color: var(--fg); font-weight: 600; }
.legal-made { margin: 1rem 0 0; font-size: 12px; color: var(--fg-3); }
@media (max-width: 560px) {
  .legal-wrap {
    padding: calc(1rem + env(safe-area-inset-top, 0px))
      max(1rem, env(safe-area-inset-right, 0px))
      calc(2.5rem + env(safe-area-inset-bottom, 0px))
      max(1rem, env(safe-area-inset-left, 0px));
  }
}
</style>
