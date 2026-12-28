import { watch } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useFeaturesStore } from '@/stores/features'
import i18n from '@/i18n'
import { routeTitle } from '@/lib/pageTitle'

const routes = [
  // Exclude the lazy import itself so native builds never ship the game.
  ...(import.meta.env.MODE === 'native' ? [] : [{
    path: '/game',
    component: () => import('@/views/DivingGameView.vue'),
    meta: { titleKey: 'game.playGame', feature: 'diving_game' },
  }]),
  {
    path: '/',
    component: () => import('@/views/HomeView.vue'),
    meta: { guestOnly: true, titleKey: 'home.meta_title', brandFirst: true },
  },
  {
    path: '/guide',
    component: () => import('@/views/GuideView.vue'),
    meta: { titleKey: 'guide.title' },
  },
  {
    // GuideTopicView swaps in the topic's own title once it knows it.
    path: '/guide/:topic',
    component: () => import('@/guide/GuideTopicView.vue'),
    props: true,
    meta: { titleKey: 'guide.title' },
  },
  {
    path: '/login',
    component: () => import('@/views/LoginView.vue'),
    meta: { guestOnly: true, titleKey: 'auth.login.title' },
  },
  {
    path: '/register',
    component: () => import('@/views/RegisterView.vue'),
    meta: { titleKey: 'auth.register.title' },
  },
  {
    path: '/register-org',
    component: () => import('@/views/RegisterOrgView.vue'),
    meta: { titleKey: 'auth.register_org.title' },
  },
  {
    // Legal pages, public, linked from every sign-up form. One view, the
    // text comes from docs/*.md (see LegalView for why it stays English).
    path: '/privacy',
    component: () => import('@/views/LegalView.vue'),
    props: { doc: 'privacy' },
    meta: { titleKey: 'legal.privacy_title' },
  },
  {
    path: '/terms',
    component: () => import('@/views/LegalView.vue'),
    props: { doc: 'terms' },
    meta: { titleKey: 'legal.terms_title' },
  },
  {
    path: '/support',
    component: () => import('@/views/LegalView.vue'),
    props: { doc: 'support' },
    meta: { titleKey: 'legal.contact' },
  },
  {
    path: '/delete-account',
    component: () => import('@/views/LegalView.vue'),
    props: { doc: 'deletion' },
    meta: { titleKey: 'profile.delete.title' },
  },
  {
    // A junior diver taking their profile over at 13 (routes/juniors.js).
    // Public, the token in the link is the credential.
    path: '/junior-handover',
    component: () => import('@/views/JuniorHandoverView.vue'),
    meta: { titleKey: 'juniors.page_title' },
  },
  {
    path: '/forgot-password',
    component: () => import('@/views/ForgotPasswordView.vue'),
    meta: { titleKey: 'auth.forgot.title' },
  },
  {
    path: '/reset-password',
    component: () => import('@/views/ResetPasswordView.vue'),
    meta: { titleKey: 'auth.reset.title' },
  },
  {
    // The link in the sign-up email. Public, the token is the credential.
    path: '/verify-email',
    component: () => import('@/views/VerifyEmailView.vue'),
    meta: { titleKey: 'auth.verify_email.title' },
  },
  {
    // Step 2 of the self-service email change (Migration 044).
    // Public route, the token in the query string is the
    // credential. The view auto-posts on mount, swaps the user's
    // email server-side, and bounces them to /login since the
    // confirm bumps token_version (kills every active session).
    path: '/confirm-email-change',
    component: () => import('@/views/ConfirmEmailChangeView.vue'),
  },
  {
    path: '/dashboard',
    component: () => import('@/views/DashboardView.vue'),
    meta: { requiresAuth: true, appShell: true },
  },
  {
    path: '/manager',
    component: () => import('@/views/ManagerView.vue'),
    // allowDelegateAdmin: a club or region admin runs the meets they
    // host, the view narrows itself to those.
    meta: { requiresAuth: true, requiresRole: ['org_admin', 'meet_manager'], allowDelegateAdmin: true, appShell: true, titleKey: 'manager.title' },
  },
  {
    path: '/payments',
    component: () => import('@/views/PaymentsAdminView.vue'),
    meta: { requiresAuth: true, requiresRole: ['org_admin'], appShell: true, feature: 'payments' },
  },
  {
    // Stripe Checkout sends every payer back here (?status=paid|canceled,
    // ?flow=<subject>). FYI this is the one place that always confirms
    // what happened.
    path: '/payments/return',
    component: () => import('@/views/PaymentReturnView.vue'),
    meta: { requiresAuth: true, appShell: true, feature: 'payments' },
  },
  {
    // First-run setup wizard: guides a brand-new org admin through
    // creating a club, sharing the invite link, and opening Meet
    // Manager. DashboardView auto-redirects here for fresh accounts;
    // the wizard itself bounces back if already completed (localStorage
    // stamp).
    path: '/setup',
    component: () => import('@/views/SetupWizardView.vue'),
    meta: { requiresAuth: true, requiresRole: ['org_admin'] },
  },
  {
    path: '/competitor',
    component: () => import('@/views/CompetitorView.vue'),
    meta: { requiresAuth: true, requiresRole: ['diver'], appShell: true },
  },
  {
    // allowGuardian: an approved guardian reaches this page too, even
    // though registration only ever made them a 'spectator'. Paying a
    // dependent's membership is the whole reason they have an account.
    path: '/membership',
    component: () => import('@/views/MembershipView.vue'),
    meta: { requiresAuth: true, requiresRole: ['diver'], allowGuardian: true, appShell: true, feature: 'payments' },
  },
  {
    // Junior profiles for under-13s (lib/juniors.js). Open to anyone signed
    // in, not behind payments: a parent adding their child needs nothing
    // else, and the page shows each person only the juniors that are theirs.
    path: '/juniors',
    component: () => import('@/views/JuniorsView.vue'),
    meta: { requiresAuth: true, appShell: true, titleKey: 'juniors.title' },
  },
  {
    path: '/guardians',
    component: () => import('@/views/GuardiansView.vue'),
    meta: { requiresAuth: true, appShell: true, feature: 'payments' },
  },
  {
    path: '/accreditation',
    component: () => import('@/views/AccreditationView.vue'),
    meta: { requiresAuth: true, requiresRole: ['judge', 'referee', 'coach', 'meet_manager'], appShell: true, feature: 'payments' },
  },
  {
    // Broadened to all signed-in users: penalties are diver-only but
    // disciplinary fines can be issued against anyone.
    path: '/charges',
    component: () => import('@/views/ChargesView.vue'),
    meta: { requiresAuth: true, appShell: true, feature: 'payments' },
  },
  {
    path: '/fines',
    component: () => import('@/views/FinesView.vue'),
    meta: { requiresAuth: true, requiresRole: ['referee', 'org_admin'], appShell: true, feature: 'payments' },
  },
  {
    // Context-adaptive: club admins manage, coaches see rosters, divers
    // see their own enrolment. No role restriction here, the view
    // decides what to show for the signed-in user.
    path: '/classes',
    component: () => import('@/views/ClassesView.vue'),
    meta: { requiresAuth: true, appShell: true, feature: 'classes' },
  },
  {
    path: '/donate',
    component: () => import('@/views/DonateView.vue'),
    meta: { requiresAuth: true, appShell: true, feature: 'payments' },
  },
  {
    // Every signed-in user can see their own payment history + export it.
    path: '/payment-history',
    component: () => import('@/views/PaymentHistoryView.vue'),
    meta: { requiresAuth: true, appShell: true, feature: 'payments' },
  },
  {
    path: '/coach',
    component: () => import('@/views/CoachView.vue'),
    meta: { requiresAuth: true, requiresRole: ['coach'], appShell: true },
  },
  {
    // Coach-on-behalf-of dive list editor, Phase 2 of the coach
    // feature bundle. Lets a coach submit / edit dive lists for
    // any of their linked divers for a given event.
    path: '/coach/dive-lists/:event_id',
    component: () => import('@/views/CoachDiveListsView.vue'),
    meta: { requiresAuth: true, requiresRole: ['coach'] },
  },
  {
    path: '/control',
    // Control Room: the Stage-Rail multi-event ControlViewV2 is now the
    // only Control Room (the legacy all-in-one ControlView was removed
    // at cutover). It runs the meet-day board: a top event bar, the
    // three columns (History · pools · Standings), concurrent live
    // pools with per-pool controllers + meet-day tools, and an advisory
    // operator lease.
    component: () => import('@/views/ControlViewV2.vue'),
    meta: { requiresAuth: true, requiresRole: ['org_admin', 'meet_manager', 'referee'], allowDelegateAdmin: true, appShell: true, titleKey: 'control.page_label' },
  },
  {
    path: '/judge',
    component: () => import('@/views/JudgeView.vue'),
    // bannersOnTop: the keypad, Submit and Signal Referee fill the bottom
    // of a judge's phone, so NotificationCenter shows its banners at the
    // top there, one at a time.
    meta: { requiresAuth: true, requiresRole: ['judge'], bannersOnTop: true },
  },
  {
    // Judge Analysis: public transparency dashboard for any judge in
    // the system. Anonymous spectators can land here from a scoreboard
    // / meet page and verify whether a panel member's calls trend with
    // a country / club / etc, same public-by-default stance as
    // /profile/:id for divers.
    //
    // /judge-profile        → owner's own analysis (auth required)
    // /judge-profile/:id    → public profile for that judge
    path: '/judge-profile/:id?',
    component: () => import('@/views/JudgeProfileView.vue'),
    meta: { requiresAuthIfNoId: true },
  },
  {
    // Public judge directory: paginated browse + search across every
    // active org's judges. Open to anonymous viewers as a discovery
    // surface for the public Judge Analysis pages.
    path: '/judges',
    component: () => import('@/views/JudgeDirectoryView.vue'),
    meta: { titleKey: 'judges_directory.title' },
  },
  {
    // Unified live + archive surface. The old /archive route was
    // retired once this view absorbed both browse-completed-meets
    // and live-broadcast modes.
    //
    // /scoreboard            → list mode (browse meets)
    // /scoreboard/:eventId   → detail mode (deep-link to one meet)
    // /scoreboard/:eventId/broadcast → projector / kiosk mode
    path: '/scoreboard/:eventId?/:mode?',
    component: () => import('@/views/ScoreboardView.vue'),
    meta: { appShell: true, titleKey: 'scoreboard.page_label' },
  },
  {
    // Record books: /records/:scope?/:id? where scope is federation,
    // region, club or continental and id is that book's uuid (or the
    // continent). Public like /scoreboard: every mark in a book already
    // sits on a public scoreboard, so there's nothing to sign in for.
    path: '/records/:scope?/:id?',
    component: () => import('@/views/RecordsView.vue'),
    // In the sitemap, so it needs a real tab / search-result title.
    meta: { appShell: true, titleKey: 'records.title' },
  },
  {
    // Judge Analysis: public-accessible landing surface that composes
    // the per-event ranking matrix (By Event) and the public judge
    // directory (By Judge). Shell for signed-in users, standalone for
    // the public, same stance as /scoreboard (no requiresAuth; appShell
    // flips the CRM shell).
    path: '/judge-analysis',
    component: () => import('@/views/JudgeAnalysisView.vue'),
    meta: { appShell: true, titleKey: 'home.hero.btn_judge_analysis' },
  },
  {
    // Results Archive: public, read-only browse of historical results
    // mined from DiveRecorder Meet Explorer into the dr_* tables. Same
    // public/appShell stance as /scoreboard.
    path: '/results-archive',
    component: () => import('@/views/DrArchiveExplorer.vue'),
    meta: { appShell: true },
  },
  {
    // Multi-event broadcast: one display, every currently-Live event
    // side by side. Auto-grids by event count (1 fills the screen, 2
    // splits horizontally, 3-4 form a 2×2 …). Refreshes its event list
    // every 30s so newly-Live events join the grid without an operator
    // action.
    path: '/broadcast/all',
    component: () => import('@/views/MultiBroadcastView.vue'),
  },
  {
    // Public meet landing page: meet metadata + every event grouped
    // by status. Each event card jumps into /scoreboard.
    path: '/meet/:id',
    component: () => import('@/views/MeetView.vue'),
  },
  {
    // Session scheduler. Public viewers get the timeline + .ics
    // feed; same-org org admins and meet managers see conflict
    // and edit affordances inside the view.
    path: '/meet/:meetId/schedule',
    component: () => import('@/views/SchedulerView.vue'),
  },
  {
    path: '/users',
    component: () => import('@/views/UserManagerView.vue'),
    meta: { requiresAuth: true, requiresRole: ['org_admin'], appShell: true, titleKey: 'user_manager.title' },
  },
  {
    // A club admin's own page: their members' pending role requests
    // and who else admins the club.
    path: '/club',
    component: () => import('@/views/MyClubView.vue'),
    meta: { requiresAuth: true, requiresClubAdmin: true, appShell: true },
  },
  {
    // Claims (phase 3): anyone signed in; the page only lists what this
    // person may see (their own claim, votes, decisions).
    path: '/claims',
    component: () => import('@/views/ClaimsView.vue'),
    meta: { requiresAuth: true, appShell: true, titleKey: 'claims.title' },
  },
  {
    // A region admin's page: the region's clubs and its pending role
    // requests (migration 088).
    path: '/region',
    component: () => import('@/views/MyRegionView.vue'),
    meta: { requiresAuth: true, requiresRegionAdmin: true, appShell: true },
  },
  {
    path: '/clubs',
    component: () => import('@/views/ClubsView.vue'),
    meta: { requiresAuth: true, requiresRole: ['org_admin', 'meet_manager'], appShell: true },
  },
  {
    path: '/teams',
    component: () => import('@/views/TeamsView.vue'),
    meta: { requiresAuth: true, requiresRole: ['org_admin', 'meet_manager'], appShell: true },
  },
  {
    path: '/teams/:teamId/events/:eventId/dive-list',
    component: () => import('@/views/TeamDiveListView.vue'),
    meta: { requiresAuth: true, requiresRole: ['org_admin', 'meet_manager'] },
  },
  {
    path: '/assign-judges',
    component: () => import('@/views/AssignJudgesView.vue'),
    // allowDelegateAdmin: a club or region admin seats the panels on
    // the meets they host (the view narrows its event list to those).
    meta: { requiresAuth: true, requiresRole: ['org_admin', 'meet_manager'], allowDelegateAdmin: true },
  },
  {
    // /profile/:id is a PUBLIC profile page, anonymous spectators
    // landing here from a scoreboard diver-link should see the
    // diver's competitive history without being bounced to /login.
    // /profile (no id) means "my profile" and still needs a session;
    // the guard below redirects in that case.
    path: '/profile/:id?',
    component: () => import('@/views/DiverProfileView.vue'),
    meta: { requiresAuthIfNoId: true, appShell: true },
  },
  {
    // Side-by-side diver comparison. Diver IDs in the query string
    // (?a=&b=) so the URL is shareable like the rest of the app.
    path: '/compare',
    component: () => import('@/views/CompareView.vue'),
    meta: { requiresAuth: true, appShell: true },
  },
  {
    path: '/events/:id/audit',
    component: () => import('@/views/ScoreAuditView.vue'),
    meta: { requiresAuth: true, requiresRole: ['org_admin', 'meet_manager'] },
  },
  {
    // Federation-wide audit log, three tabs: recent activity, score
    // corrections, role changes. Org-admin gated; sysadmin passes the
    // same gate (the API enforces org scope) and gets an extra "all
    // orgs" filter inside the view.
    path: '/audit',
    component: () => import('@/views/AuditLogView.vue'),
    meta: { requiresAuth: true, requiresRole: ['org_admin'], appShell: true },
  },
  {
    // Platform kill switches. requiresSysadmin, not requiresRole: these
    // flags are global, and hasRole() waves a system admin through any role
    // check, so an org_admin-shaped gate would let every federation admin
    // switch payments on for the whole box.
    path: '/admin/features',
    component: () => import('@/views/FeatureFlagsView.vue'),
    meta: { requiresAuth: true, requiresSysadmin: true, appShell: true },
  },
  {
    // Notifications inbox: every push notification + in-app banner
    // sent to the signed-in user. Available to any authenticated user
    // (each row is scoped server-side).
    path: '/settings',
    component: () => import('@/views/SettingsView.vue'),
    meta: { requiresAuth: true, appShell: true },
  },
  {
    path: '/inbox',
    component: () => import('@/views/InboxView.vue'),
    meta: { requiresAuth: true, appShell: true, titleKey: 'inbox.title' },
  },
  {
    // Diver meet-day view: focused phone-deck experience for an
    // athlete mid-competition. Shows their next dive, queue position,
    // current rank, and what they need to score for gold/silver/bronze.
    // Powered by /api/events/:id/me-meet-day, which gates on
    // competitor_dive_lists membership so any diver entered in the
    // event reaches it.
    path: '/me/meet/:eventId',
    component: () => import('@/views/MeetDayView.vue'),
    meta: { requiresAuth: true },
  },
  {
    // Dive Directory browser: read the World Aquatics catalog,
    // add custom rows for poolside / progression dives. Anyone
    // signed in can browse; the create/edit/delete affordances
    // gate themselves on row.is_custom + same-org membership.
    path: '/dive-directory',
    component: () => import('@/views/DiveDirectoryView.vue'),
    meta: { requiresAuth: true, appShell: true },
  },
  {
    // Cut 3 referee sign-off, the page where a referee types the
    // 6-digit handoff code the meet manager generated on thier device.
    path: '/sign-off-codes',
    component: () => import('@/views/SignOffCodeView.vue'),
    meta: { requiresAuth: true, requiresRole: ['referee', 'org_admin'] },
  },
  {
    // Anything else (an old link, a typo, the palette's old '/dives')
    // used to render an empty RouterView: a blank page with no way
    // out. Send it home; '/' forwards signed-in users to the dashboard.
    path: '/:pathMatch(.*)*',
    redirect: '/',
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
})

// The guard is called after app.use(createPinia()) so the store is safe to access here.
// We call useAuthStore() inside the guard (not at module scope) so Pinia is active.
//
// Auth redirects preserve the user's original URL as `?next=` so
// LoginView can land them on the page they were aiming at after
// sign-in. Used by the referee-side QR sign-off flow (scan QR ⇒
// land on /sign-off-codes?code=… ⇒ if logged out, bounced to
// /login?next=%2Fsign-off-codes%3Fcode%3D… ⇒ back to the deep
// link after sign-in). LoginView validates `next` is a same-
// origin path before honouring it (open-redirect guard).
function bounceToLogin(to) {
  // Don't pass next when the user was already heading to /login
  // (watch out for loops there) or to a guest-only entry point.
  if (to.path === '/login') return '/login'
  return {
    path: '/login',
    query: { next: to.fullPath },
  }
}

router.beforeEach((to, from, next) => {
  const auth = useAuthStore()
  const isLoggedIn = auth.isLoggedIn

  // Redirect logged-in users away from guest-only pages
  if (to.meta.guestOnly && isLoggedIn) {
    return next('/dashboard')
  }

  // Require auth
  if (to.meta.requiresAuth && !isLoggedIn) {
    return next(bounceToLogin(to))
  }

  // Public-with-id, owner-private without: /profile/:id is open to
  // anonymous viewers, but /profile (no id) means the viewer's own
  // profile and so needs a session.
  if (to.meta.requiresAuthIfNoId && !isLoggedIn && !to.params.id) {
    return next(bounceToLogin(to))
  }

  // Feature kill switches (lib/features.js, migration 085). A route whose
  // product area is switched off doesn't exist as far as the user is
  // concerned, so bounce to the dashboard rather than render a screen whose
  // every API call would 503.
  //
  // Checked BEFORE the role gate on purpose: "payments are off" is the true
  // reason, and telling an org_admin they lack a role for /payments would
  // send whoever debugs it next down entirely the wrong hole.
  //
  // The store is loaded before mount (src/main.js), and it defaults to all
  // flags off, so the worst a race can do is bounce someone who then finds
  // the link waiting for them on the next navigation.
  if (to.meta.feature && !useFeaturesStore().enabled(to.meta.feature)) {
    if (to.meta.feature === 'diving_game' && !isLoggedIn) return next('/')
    return next('/dashboard')
  }

  // Platform-operator screens. Separate from requiresRole because
  // auth.hasRole() answers true to everything for a system admin, so there
  // is no role name that means "system admin and nobody else".
  if (to.meta.requiresSysadmin && isLoggedIn && !auth.user?.is_system_admin) {
    return next('/dashboard')
  }

  // Require specific roles. Routes flagged allowGuardian also open up
  // for anyone with an approved dependent, since a parent paying on a
  // minor's behalf never gets a role of their own.
  if (to.meta.requiresClubAdmin && isLoggedIn && !auth.isClubAdmin && !auth.user?.is_system_admin) {
    return next('/dashboard')
  }
  if (to.meta.requiresRegionAdmin && isLoggedIn && !auth.isRegionAdmin && !auth.user?.is_system_admin) {
    return next('/dashboard')
  }

  if (to.meta.requiresRole && isLoggedIn) {
    const allowed = auth.hasAnyRole(to.meta.requiresRole)
      || (to.meta.allowGuardian && auth.hasDependents)
      || (to.meta.allowDelegateAdmin && (auth.isClubAdmin || auth.isRegionAdmin))
    if (!allowed) {
      return next('/dashboard')
    }
  }

  next()
})

// Tab titles (src/lib/pageTitle.js). Re-applied when the language changes
// too, since switching locale doesn't navigate.
router.afterEach((to) => {
  document.title = routeTitle(to, i18n.global.t)
})
watch(i18n.global.locale, () => {
  document.title = routeTitle(router.currentRoute.value, i18n.global.t)
})

export default router
