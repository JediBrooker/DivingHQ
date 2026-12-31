# Agent guide

A short orientation for AI agents (and humans-doing-AI-work) on this codebase.
Read once at the start of a session. Keeps you from rediscovering the same
patterns and bugs that already cost previous sessions real cycles.

If anything in this file looks wrong vs. the code, **the code is the source
of truth** — fix this file as part of the same commit.

## Production deployments

Use the existing SSH key on the Mac to connect directly to `root@192.168.0.2`
over the local network. Do not use Tailscale SSH. Keep the private key on
the Mac. Run deployment commands inside Proxmox container `120` (`divinghq`)
from `~/DiveRecorder`.

Verify the target, branch, working tree, and current commit first.

```sh
ssh -o BatchMode=yes -o PreferredAuthentications=publickey root@192.168.0.2 \
  "pct exec 120 -- bash -lc 'cd ~/DiveRecorder && hostname && git status -sb && git rev-parse HEAD'"
```

When a production deployment is requested, confirm the intended `main`
commit passed CI, check for live events, and verify the latest backup.
Preserve the server's untracked `ops/observability/docker-compose.override.yml`.
If it blocks `deploy.sh`, temporarily exclude only that path in the server's
`.git/info/exclude` and restore the original exclusions afterwards.

Use the same SSH command with `cd ~/DiveRecorder && ./deploy.sh` inside
`bash -lc`. For breaking migrations, follow the maintenance procedure under
[Schema migrations](#schema-migrations). Verify [production health](https://divinghq.app/api/health)
and the [deployed commit](https://divinghq.app/api/ops/status) afterwards.

---

## ⚠️ World Aquatics rules — required reading before diving-rules work

The official **World Aquatics Competition Regulations** (in force as of
February 2026) are committed at:

> [`docs/2026-02-18_World-Aquatics_CR-Final.pdf`](./docs/2026-02-18_World-Aquatics_CR-Final.pdf)

**Diving rules live in PART FOUR (page 123 onwards).** Before designing,
implementing, fixing, or auditing anything that touches:

- Competition format (preliminary / semi-final / final)
- Stage progression / advancement / reserves
- Dive lists / Statement of Dives / change-of-dives windows
- Start order, dive order, withdrawal handling
- Judging, scoring rules, panel sizes, trim algorithm
- Synchro pairs, team events, age-group eligibility
- Degree of Difficulty, dive-code designations, position codes
- Anything cited as a "WA Rule" or "Article" in code or UI

…**read the PDF first**. Don't rely on memory and don't paraphrase rule
numbers — quote the specific Article number after verifying it in the
document. The Article numbering in PART FOUR is `4.x.x`, `6.x.x` etc., NOT
`Rule 2.1.x` (which belongs to general competitions / swimming and does
not govern diving). Past sessions have shipped wrong citations by guessing;
that mistake is permanently called out here so it doesn't happen again.

Quick PDF read: `pdftotext docs/2026-02-18_World-Aquatics_CR-Final.pdf - | awk '/^PART FOUR: DIVING RULES$/,/^PART FIVE/' | less`
gets you the diving section as plain text on stdout. Add `grep -n` for
specific search terms.

Pin the most-referenced articles here as a hint, but **always re-confirm
in the PDF** before citing:

| Article | Topic |
|---|---|
| 4.1.8 | Semi-final start order — reverse of preliminary ranking |
| 4.1.10 | Subsequent stages — reverse-rank from the previous stage |
| 4.1.12 | Advancement when a qualifier withdraws |
| 4.1.13 | Points reset at the start of each subsequent stage |
| 6.6.x  | Statement of Dives — initial submission deadlines (24h / 3h) |
| 6.7.3  | Change-of-dives — 30 min after end of previous stage |
| 6.10   | Synchro/team substitution window |
| 7      | Technical officials |
| 10     | Refereeing and judging dives |
| 11     | Synchronisation judging |

**Diving World Cup Super Final** has its own additional regulations
in `docs/2026.03.05-…-Super-Final…pdf` Appendix 3:

| Section | Topic |
|---|---|
| §1.1   | Top-12 qualification + max 2 per Federation |
| §1.2   | Three-stage chain: H2H → SF → F (3 / 2-3 / 5-6 dives) |
| §2.1   | H2H pairing (12v1, 11v2, …) + group split (G1/G2) + dive sequence within a group |
| §2.2   | SF — 6 winners regroup; reverse-rank within group; carry forward H2H |
| §2.3   | F — top-2 per SF group; scores reset; reverse-rank from SF |
| §3     | Score carry rules (H2H→SF carries; F resets) |
| §4.1   | F change-of-dives window — 15 min between SF and F, latest 5 min before F |
| §5.1   | Pre-Super-Final reserve replacement (synchro pool) |
| §6     | Dive-offs — single-dive tie-break at end of H2H or SF |
| §7     | Final 1-12 ranking layout: 1-4 from F; 5-6 from H2H+SF; 7-12 from H2H |

If you're not sure whether a feature touches WA rules, err toward reading
the PDF section. Better to spend a minute confirming a citation than to
ship code (or docs) that misrepresents the rule.

---

## Where things live

| Folder | What's there |
|---|---|
| `server.js`           | Express + Socket.IO bootstrap, middleware, route mounts, SPA fallback, boot checks. Has a TOC at the top with `[SECTION: NAME]` anchors — Cmd-F for any of them to jump straight there. ~1,700 lines; the handlers themselves live in `routes/`. |
| `routes/`             | About 40 route modules extracted from `server.js` (`auth.js`, `scoreboard.js`, `control-room.js`, `meets.js`, `payments.js`, ...), plus `routes/events/` for event CRUD, stages, reserves, dive-offs and the Super Final, and `routes/socket.js`, which holds every Socket.IO handler. Pattern: factory function returning an Express router. |
| `lib/middleware.js`   | The auth + RBAC + payload-validation perimeter. Every gate the API uses to reject a request lives here. **Read this whole file** when reviewing security. |
| `lib/features.js`     | Runtime kill switches (`payments`, `classes`), backed by the `feature_flags` table. `requireFeature('x')` is the Express gate; sysadmins toggle at `/admin/features`. Both ship OFF. See the invariant below. |
| `db/queries.js`       | Shared SQL CTE templates (`PER_DIVE`, `FULL_FIELD_RANKING`). Used by the analytics endpoint. |
| `migrations/`         | Numbered SQL migration files (`0NN_*.sql`). Run via `npm run migrate`. |
| `init.sql`            | Schema bootstrap baseline from empty, currently pinned at version 53; run migrations above that baseline to reach HEAD. Do not bump `schema_meta.version` unless the later migrations are ported into this file. |
| `scripts/migrate.js`  | Migration runner. Reads `schema_meta.version`, applies pending files in order. `npm run migrate -- --dry` for plan-only. |
| `src/types.js`        | JSDoc `@typedef`s for every API response shape. Reference via `/** @type {import('@/types').DiverProfile} */`. |
| `src/composables/`    | Vue composables. **ESM** (sub-package.json `type: module`). Pure logic ones (`useScoreTrim`, `useScoreCategories`) are unit-tested in `test/score-trim.test.js`. |
| `docs/design-system.md` | Frontend token/component conventions. Read before adding new view CSS, shared UI classes, or reusable components. |
| `docs/socket-events.md` | Socket.IO event registry — every event the server listens for or emits, the role gate, and the payload shape. **Update this in the same commit when you add or change an event.** |
| `ops/`                | Operator bits that run beside the app: the observability stack, the replica runbook, and `ops/watch/`, the Cloudflare Worker that checks `/api/health` + `/api/ops/status` from outside and emails alerts (its own `wrangler.toml`, no npm deps, deployed by hand). |
| `test/`               | `node:test` suites. `syntax`, `calc`, `score-trim` run without a DB; `integration` skips when DB unreachable. |
| `scripts/ops/`, `ops/` | Box operations: `backup-db.sh` (nightly dump + encrypted R2 copy), `restore-check.sh` (weekly scratch restore), their cron / logrotate files in `ops/cron/`, the Prometheus / Loki / Grafana stack in `ops/observability/`. **[ops/backups/README.md](./ops/backups/README.md)** is the install guide and restore runbook. Tests for anything that runs a script there must point `OPS_STATE_DIR` / `BACKUP_DIR` at a temp dir: `deploy.sh` runs `test:safe` on the live box. |

---

## Stack at a glance

- **Backend**: Node 22 (`engines` is `>=22 <23`, same as `.nvmrc` and CI)
  + Express 5 + Socket.IO 4 + node-postgres (`pg`). PostgreSQL 14+ with
  `uuid-ossp` and `pgcrypto`. Auth is a JWT: the SPA carries it in an
  httpOnly session cookie, and an `Authorization: Bearer …` header is also
  accepted and wins when both are present (`extractToken` in
  `lib/middleware.js`; API clients and the e2e harness use the header).
- **Frontend**: Vue 3 (`<script setup>`) + Vite 6 + Vue Router + Pinia.
  PWA via `public/sw.js` (cache v8: network-first navigation, cache-first
  hashed `/assets`, chunks from superseded builds pruned when a new shell
  lands; `src/lib/staleChunk.js` reloads a tab that outlived a deploy).
  IndexedDB stale-while-revalidate via `src/lib/idbCache.js`.
- **Tests**: `node:test` over every `test/*.test.js`, discovered by
  `scripts/run-tests.js` (`npm test` runs them all; `npm run test:safe`
  leaves out `integration.test.js` and `*.integration.test.js`, which need
  Postgres). Playwright e2e under `test/e2e/`. CI runs both against a
  Postgres service container. Every test entry point resolves its database
  through `test/support/test-db.js` and refuses one whose name doesn't
  contain `test`.

### Native app prototype

`ios/` and `android/` are the Capacitor source projects; `capacitor.config.json`
points at the separate `dist-native/` bundle. Build/sync with
`VITE_NATIVE_API_ORIGIN=https://your-staging-host npm run native:sync`, then
`npm run native:ios` or `npm run native:android`. The HTTPS origin must be explicit;
never put a production `server.url` remote wrapper in the config. See
`docs/native-apps.md` for commands, platform requirements and outstanding beta work.

`src/native-main.js` installs native HTTP before the shared app loads. Only the
configured API origin gets the native cookie jar; API redirects are refused,
Set-Cookie response headers are stripped, and browser service workers/Web Push
are disabled. Session cookies stay HttpOnly and persist to the signed JWT
expiry on web and native alike; `renewSessionCookie` (`lib/middleware.js`)
re-mints a cookie older than a day, so only Sign out, a `token_version`
revocation or `JWT_EXPIRY` (90d) of disuse ends one. No bearer belongs in JS storage or
Preferences. Native sockets exchange that HTTP session for a short-lived,
socket-only ticket (`lib/socket-ticket.js`); HTTP middleware must keep rejecting
those tickets. Existing per-event role and token-version gates remain mandatory.
Do not broaden CORS or add release cleartext allowances to make a device test pass.

---

## Invariants you must not break

### JWT payload shape

`verifyToken` decodes the JWT into `req.user`:

```ts
{
  id: string,                    // ← UUID. NOT user_id, NOT userId, NOT uid.
  username: string,
  full_name: string,
  org_id: string,                // primary org
  org_roles: string[],           // ['org_admin', 'meet_manager', 'judge', ...]
  is_system_admin: boolean,
}
```

Two counters ride along too. `tv` is `users.token_version`: bump it
(`bumpTokenVersion`) only for things that should end every session, like a
password or 2FA change, suspension or a DOB correction. `cv` is
`users.claims_version` (migration 106): anything that changes what's in
the token (a role grant or revoke, a claim approved or revoked, a move to
another org) calls `bumpClaimsVersion`, and `verifyToken` / the socket
checks rebuild the claims from the DB on the next request instead of
signing the person out. Don't reach for `bumpTokenVersion` for a role
change, that's the logout we got rid of.

**The single most common bug in this repo's history is using
`req.user.user_id`.** Don't. The audit pass found three handlers doing
this; if you find a fourth, fix it and grep the rest of the file.

### Sysadmin bypass pattern

Every org-scoped query uses this exact shape:

```sql
WHERE id = $1 AND ($2::boolean OR org_id = $3)
-- params: [id, !!req.user.is_system_admin, req.user.org_id]
```

When you write a new query against an org-scoped resource, use this pattern.
Don't invent a different one. There's also a route-level helper
`ensureEventOrgGate(req, res, paramName)` for the simple "is this event in
my org?" case.

### Org-resource cross-checks

When an endpoint lets one user attach another (manager, judge, team) to an
event, you **must** confirm the attachee's org matches the event's org.
The helper is `isInSameOrg(db, eventOrgId, id, kind)`. Without this you've
opened an IDOR — the audit caught three of these.

### Role gates on socket events

Socket handlers that mutate state (`submit_score`, `set_active_diver`,
`referee_*`, `meet_hold`, `meet_resume`, `announce_score`, `judge_signal`,
`claim_event_control`) must check the caller first. In `routes/socket.js`
the Control Room writes go through `guardControl`: `socketRequireRole`
(signed in, not in maintenance mode), then `socketCanManageEvent` (token
version current, event in the caller's org, a control role or a delegate
of the event), then the rate limit. `submit_score` and `judge_signal` pass
`socketRequireRole` and then do their own role/panel checks. Ids off the
wire go through `isUuid` (`lib/uuid.js`), never `String(x)` and a regex.
Anonymous spectators connect without a token and
that's intentional, but they can only listen, never emit. **Don't fall back
to `data.judge_id`** — that's the spoof the audit closed.
`docs/socket-events.md` has the per-event gates.

### Hand-entered scores follow the host

Only the meet managers of whoever hosts the meet change a score by hand:
manual entry, `PUT /api/scores/:id`, conflict resolution and a dive-off's
scores or winner all ask `scoreAuthority` (`lib/middleware.js`) inside
their transaction. A club's meet is its club admins plus meet managers and
event managers who are members of the club; a region's meet is its region
admins plus meet managers and event managers from its clubs; anything else
is the org's admins and meet managers plus the event's managers. It does
not inherit up or down (the federation can't retype a club night's score).
Judges' own `submit_score` and the referee calls keep their own gates. A
new path that writes a score value goes through the same helper, not a
role list, and the Control Room reads `can_change_scores` off
`/api/events` to hide what the caller can't do.

### Score validation

Any code path that accepts a score must validate `0 ≤ n ≤ 10` in 0.5
increments. Helper is `isValidScore(s)` in `lib/score-audit.js` (the HTTP
writes reach it through `scoreBodyError`, `routes/socket.js` requires it
directly, and `lib/middleware.js` re-exports the same function). A number
or a plain numeric string only: `null`, `""` and `false` aren't a 0. The
HTTP and Socket paths must agree, otherwise one becomes a back-door.

### Feature flags: `configured` is not `enabled`

`payments` and `classes` are switched off at launch and live in the
`feature_flags` table (migration 085). Two rules keep this honest.

**Flags fail closed.** An unknown key, a missing row, a database that wouldn't
answer at boot: all of it reads as *off*. `lib/features.js` never defaults a
flag on, and the server refuses to serve if it can't read the table.

**`lib/stripe.js` exposes two different booleans, and swapping them loses
money:**

```js
payments.configured  // STRIPE_SECRET_KEY is set, so a Stripe client exists
payments.enabled     // configured AND the 'payments' flag is on
```

Anything that starts a *new* flow of money (checkout, Connect onboarding,
transfers) asserts `enabled`. Anything that *reconciles money already in
flight* (webhook signature verification, refunds, expiring or resuming a
checkout session, the retrieves) asserts `configured`. Gate the webhook on
`enabled` and switching payments off strands every open checkout: card
charged, nothing fulfilled. That's the same hole the boot check in
`lib/stripe.js` refuses to start over.

`payments.enabled` is a **getter**, not a snapshot, so a toggle from
`/admin/features` lands on the next request rather than the next restart.
Don't spread the object (`{...payments}`) or you'll freeze it. Same reason
`lib/auto-withdraw.js` re-checks the flag each sweep instead of at `start()`.

Frontend: a route hides behind `meta.feature`, a nav entry behind `feature:`
(`src/components/AppShell.vue`), a guide topic behind `feature:` in
`src/guide/topics.js`, and anything mounted inside an ungated screen (fee
cards, the Billing column, fee editors) behind `useFeaturesStore()`. The fee
editors go through `useCanEditFees()`, which also wants an org role the fee
routes accept, so club and region admins never mount them and never eat a
403 toast. The e2e suite forces flags on with
`FEATURE_FLAGS_ON=payments,classes,signups` in `playwright.config.js` (that
env var is a force-ON-only override, read once at construction); to see a
screen with a flag off, fake `/api/features` per page like
`test/e2e/club-onboarding.spec.js` does.

**Registration** (`signups`, migration 086, seeded ON) is a flag too, not the
old `SIGNUPS_ENABLED` env var. The gate lives in `routes/auth.js`
(`signupsOpen()`), and `/api/auth/signups-status` reports it. Login and every
existing-account flow stay open regardless.

**Maintenance mode** (`maintenance`, migration 086, seeded off) is a global
read-only lockdown. `maintenanceGate` in `server.js` refuses non-sysadmin
write-method requests (allowlist: login, logout, health, `/webhooks/`); the
socket side is one check, `socketMaintenanceBlocked` (`lib/middleware.js`),
which `socketRequireRole` and `socketCanManageEvent` both run: `submit_score`
and `judge_signal` pass `socketRequireRole` before their own panel checks, the
Control Room events pass it (`guardControl`) and then `socketCanManageEvent`,
and `notification:ack` (no role needed) calls it directly. Every mutating socket event has to reach that
check and not roll its own. `MaintenanceBanner.vue` shows the notice, suppressed in the chromeless
broadcast/overlay modes. `bootChecks()` loads flags before `listen()`, so a
test that `require()`s `server.js` (`integration.test.js` and
`rehearsal.integration.test.js` do) must call `features.load()` itself,
everything reads fail-closed until it does.

### Club-first orgs (migration 087)

`organisations.claim_state` is `'claimed'` for a real federation and
`'unclaimed'` for a country account clubs started themselves
(`docs/club-first-onboarding.md`). An unclaimed org has **no org_admin**, so
anything you gate on `org_admin` alone is unreachable there. Club admins
(`club_admins` rows) run their own club's meets via the delegate helpers
above. When you add a meet or event route, decide whether a club admin of
the host club should pass, and use the shared helpers rather than a fresh
`org_roles.includes` check. `club_admin_of` rides on the login and
`/api/auth/me` bodies for the SPA; the server never trusts it. Those
bodies are built in one place, `addSessionExtras()` in `routes/auth.js`
(it also carries `has_dependents`, `region_admin_of` and `has_claim`), so
add the next body-only flag there, not to each login path.

An unclaimed org or region becomes claimed through `lib/claims.js`
(migration 089), never by editing `claim_state` by hand: approval also
grants the claimant their role, audit-logs it and notifies the clubs, and a
revoke has to undo it. A national revoke goes further than the claimant's
own role: every org_admin and meet_manager in the org, referee grants made
since the approval by anyone but a sysadmin (referee reaches every meet in
the org, same as the other two), club / region admin rows created since the
approval, event manager seats those people handed out, and region claims
the federation approved (migration 092, `unwindOrgClaim`). If you add a new way to hand out
authority inside an org, check that revoke still takes it back.

**One org per country at signup** (migration 093). `organisations.country_code`
is alpha-3, and signups find their org by it (`resolveCountryOrg` in
`routes/auth.js`, `/api/orgs/by-country`), matching the alpha-2 form too for
rows the backfill hasn't reached. `register-org` needs a country; for any
code in `lib/countries.json` it opens a claim (on the clubs' account, a
region, or a country account it starts for the purpose, reviewed by the
sysadmin) or refuses (`409 already_claimed` when a federation already runs
the country), and never creates a pending org. The legacy pending org is
only for codes outside the catalogue, which is what the `TST` test fixtures
use. A pending org for a country makes `resolveCountryOrg` refuse
(`409 federation_pending`) rather than start an unclaimed account beside it.
When you read a code back off an org row, use `countryFromStored` (it takes
the padded / alpha-2 forms); `countryByCode` is for input and is alpha-3 only.
Don't add another path that creates an org for a real country.

**`country_code` on a diver row is the representation code** (migration
090): the scoreboard, recap, Control Room, PDF and venue queries emit
`event_rep_code(event, user, home_country)` in that slot, which is the
diver's country, state short code or club short code depending on the
meet's `represent_as`, taken from the entry-time snapshot on
`competitor_dive_lists`. When you add a diver-facing query, use the same
function rather than `o.country_code`, or that surface will ignore the
meet's setting. Judges, orgs and meets keep a real country code. The
snapshot wins outright when there is one (migration 095): today's club is
only consulted for entries older than 090, and a synchro partner entered
on the lead's row has their own `partner_rep_*` snapshot. Anything that
needs the underlying club / region ids rather than the printed code (the
region-record lookup does) goes through `event_rep_ids()`, not its own
join on `users.club_id`. Team standings rows put `event_team_rep_code()` in
the same slot and the team short code in `club_name`; build them with
`teamStandingsCte()` rather than a fourth inline copy.

Regions (migration 088) sit one level above clubs: a `region_admins` row
reaches meets hosted by the region or by any club in it, never another
region's. Same helpers, same rule. `region_admin_of` rides alongside
`club_admin_of`.

**`clubs.status` is `'active'` or `'pending'`** (migration 096,
`docs/club-first-onboarding.md` §20). A club founded at signup under a
claimed federation waits for its org admin unless the org has
`auto_approve_clubs` on; everything else is `'active'`, and so is any insert
that doesn't say, so the default fails open to the old behaviour. A pending
club is nobody's to pick or run: when you add a club picker, a "which club"
check on the wire, or an authority path that goes through a club (hosting,
club admins, payments, records, rep codes), filter on `status = 'active'` or
answer 409 `club_pending`, and add a test. Deciding lives in
`lib/club-approvals.js`, never a hand-written `UPDATE clubs SET status`.

**Junior profiles: under-13s nobody signs in to** (migration 107,
`lib/juniors.js`, `routes/juniors.js`, guide topic `junior-divers`).
Accounts are 13+ (`lib/direct-use-age.js`), so a younger diver is a
`users` row with no password and no email plus a `junior_profiles` row.
A parent, coach or club admin adds one; it's confirmed on the reviewer ladder (`nearestReviewers`: the federation's admins, else the
club's, its region's, then the sysadmin), and nobody confirms one they
added as parent or coach. The diver role is only granted on confirmation,
so a pending junior can't be entered anywhere. Three things lean on
"looked after" (`lookedAfterSql`: a pending/active junior, or anyone whose
DOB says under 13): `lib/push.js sendNotification` sends their
notifications to their approved guardians with the child's name on the
front, `sendEventAudienceEmails` mails the guardians instead, and the
public search excludes protected divers. Profile access for under-18s,
unknown ages, and people who have hidden their results is limited to their
own people (`profileHiddenFrom`). Migration 115 separates live names from the
history switch on My Profile. Completed events from before the change keep
migration 114's permission rules. Always read the event status from the
database. New scoreboards, recaps, and venue feeds show a named junior's
active entry club and representation code. Event codes hide both. Older
name-only permissions never grant club details. Keep junior profile links
private and leave club details off public junior exports. The recap counts
medals from the ranked entry codes on the server. Only group codes and
medal counts belong in `medal_table`, never a link to a masked result.
Apply `lib/result-privacy.js` at the public boundary after a cache
hit, for both partners, and never store the filtered version in an official
roster. Require a date of birth to grant the diver role or accept entries.
Production privileged accounts require 2FA at their next sign-in. See
`lib/privileged-access.js` and [privacy operations](./ops/privacy.md). A new diver-facing profile or
search surface has to do the same, and a new notification path should go
through `push.sendNotification` rather than writing `notifications` rows
itself, or a child's parents never hear about it.

**Some things belong to their maker, not the hierarchy.** Meets follow the
"your level and below" rule, but saved event templates (migration 104,
`docs/club-first-onboarding.md` §21) are the owner's alone: an org's for its
org_admin / meet_manager, a club's for its club admins, a region's for its
region admins, and nobody up or down the chain sees the others'. A club or
region row has `org_id` NULL, so `WHERE org_id = $1` on `event_templates`
means the org's own. Seats go through `CLUB_SEAT_SQL` / `REGION_SEAT_SQL`
(`lib/middleware.js`); an org role never opens a club's scope.

### Automatic Diver access (migration 116)

Diver requests bypass manual review. Email verification, password reset,
and a signed-in request use `grant_pending_divers(userId)`. Only the migration
passes NULL to process the backlog. Keep junior confirmation separate.

### Membership (migration 117)

`lib/membership.js` checks the destination’s registration, transfer, or
club policy. A verified applicant without federation membership keeps
personal roles in `INDEPENDENT_ORG_ID`. Never offer that internal account
as a destination or treat it as a shared directory. Club applications
follow federation acceptance. `routes/club-changes.js` owns consent,
transfer cleanup, and outgoing notification. Only the destination reviews.

### Missing destinations and club claims (migration 118)

`routes/directory-requests.js` resolves independent reviewers through
`directory_reviewers` in region, federation, and platform order. Creating
a missing destination calls `startMove` as the applicant. Only a separate
club claim can create a seat here. Revoke by the recorded seat ID so an
administrator appointed later keeps their access.

### Schema migrations

Every change goes in **two** places:

1. **`migrations/0NN_<name>.sql`** — a numbered file that brings an existing
   DB up to the same version. Idempotent (`IF NOT EXISTS`, `ON CONFLICT`).
   End with the standard `INSERT INTO schema_meta … ON CONFLICT (id) DO
   UPDATE` block bumping `version`.
2. **`init.sql`** — today this is a pinned bootstrap baseline, not HEAD.
   Do not change the version stamp unless you also port every later migration
   into the file. If a task explicitly moves the baseline forward, update the
   column defs, indexes, and `INSERT INTO public.schema_meta (id, version)`
   line together.

Run `npm run migrate` against a target DB to apply pending migrations in
order. The runner reads `schema_meta.version` and applies any numbered file
above it.

`deploy.sh` migrates, runs the tests, and only then restarts PM2, so the
previous release keeps serving against the new schema for a few minutes (and
indefinitely if the tests fail). If a migration breaks that code (dropping
or re-keying something it writes through, like 094's records keys), add it
to `scripts/migration-compat.js`. `deploy.sh` then stops before migrating
until the operator has switched maintenance mode on and passed
`--allow-breaking`, and its failure message says roll forward, not back.

---

## Repeated patterns and where the helpers live

| Job | Helper | File |
|---|---|---|
| Decode JWT | `verifyToken` middleware | `lib/middleware.js` |
| Require any of N org roles | `requireOrgRole([...])` | `lib/middleware.js` |
| Require event manager OR same-org admin | `requireEventManager()` | `lib/middleware.js` |
| Require sysadmin only | `requireSystemAdmin` | `lib/middleware.js` |
| Confirm event ID belongs to caller's org (read paths) | `ensureEventOrgGate(req, res, paramName)` | `lib/middleware.js` |
| Confirm a target user/team belongs to the event's org | `isInSameOrg(db, eventOrgId, id, kind)` | `lib/middleware.js` |
| Auth + maintenance gate for socket writes | `socketRequireRole(socket, [...])` | `lib/middleware.js` |
| Auth gate for socket events (per event: org, role or delegate, token version; refreshes the socket's roles first when `claims_version` moved, via `refreshSocketSession`) | `socketCanManageEvent(socket, eventId, roles)`, wrapped with the rate limit as `guardControl` in `routes/socket.js` | `lib/middleware.js` |
| Is this socket locked out by maintenance mode? | `socketMaintenanceBlocked(socket)` | `lib/middleware.js` |
| Read TRUST_PROXY (Express value; the socket side uses Express's compiled `app.get("trust proxy fn")`, with the hop count only as a fallback) | `expressTrustProxy()` / `trustProxyHops()` | `lib/trust-proxy.js` |
| Audit snapshot + purge (daily, high-water mark) | `createAuditSnapshot({ pool, logger })` | `lib/audit-snapshot.js` |
| When an event took place, for analytics dates | `EVENT_DATE` / `EVENT_DATE_FILTER` | `db/queries.js` |
| Validate a score from the wire (0–10, half-points) | `isValidScore(s)` / `scoreBodyError(v, label)` | `lib/score-audit.js` (re-exported by `lib/middleware.js`) |
| Parse `?from_date=&to_date=` query params | `parseDateRange(query)` | `lib/middleware.js` |
| Rate-limit one router's routes (never `app.use(limiter, router)`, that counts every later request too) | `limitRoutes(limiter, router)` | `lib/scoped-limiter.js` |
| Public health + backup / restore-check / deploy state for the outside monitor (shape shared with it, change both) | `GET /api/ops/status`, state files read by `readOpsState()`, 5xx window `createRequestWindow()` | `routes/ops-status.js`, `lib/ops-state.js`, `lib/request-window.js` |
| Who may read `/metrics` (anything through Cloudflare is a 404 without the token) | `createMetricsGate()` / `cameThroughCloudflare(headers)` | `lib/metrics-access.js` |
| Per-query catch-and-log (analytics) | `runQuery(label, sql, params)` | inline in `/api/divers/:id/analytics` |
| Standard analytics CTE for per-dive rows | `PER_DIVE` | `db/queries.js` |
| Standard analytics CTE for full-field ranking (the standings' scope, so a team event ranks the team, reserves stay out and a Super Final semi keeps its carry; `latest: n` ranks only the n newest events by event date) | `FULL_FIELD_RANKING` / `fullFieldRanking({ latest })` | `db/queries.js` |
| A diver's scored dives, a synchro pair stored under the lead included (WHERE fragment; `competing: true` drops reserve rows, for places) | `diverDivesWhere(param, { competing })` | `db/queries.js` |
| Which scores make an event's standings (withdrawn divers keep theirs, reserves out, Super Final carry for divers in the stage) | `standingsScoreScope()`; as a per_dive CTE, `standingsPerDiveCte({ select })` (UNION form, keeps the event-id pushdown); over many events at once, `standingsPerDiveForEventsCte({ events })`; who's in a stage, `stageMembers()` | `lib/scoring-sql.js` |
| May this caller see an event's scores? (Live/Completed public, else host or participating org) | `ensureEventVisible(pool, req, res, eventId)`, or `canSeeEvent(db, eventRow, user)` when the handler already has the row | `lib/event-visibility.js` |
| Is this id a UUID string? (the one test, sockets and gates included) | `isUuid(v)` / `router.param("id", requireUuidParam)` | `lib/uuid.js` |
| Malformed id in a path (404) or a filter (400), not a Postgres 500 | `uuidParams(router, ...names)` / `rejectBadUuidQuery(req, res, ...names)` | `lib/uuid-params.js` (built on `lib/uuid.js`) |
| A PDF export (each script in its own Noto font when the box has it, WinAnsi folding for the rest). Keep asking for `Helvetica` / `-Bold` / `-Oblique`; the document maps those onto the fonts, measures and draws per run. Tests that read PDF text pin `PDF_FONT_DIR=none` | `createPdfDocument()` / `pdfTranslate()` | `lib/pdf-document.js` (files: `lib/pdf-fonts.js`, runs and bidi: `lib/pdf-scripts.js`, folding: `lib/pdf-fold.js`) |
| The Control Room's live queue (competing rows only, swap in a fresh roster, next diver) | `competingQueue` / `rebaseQueue` / `nextQueueIndex` | `src/composables/useLivePools.js` |
| Rebuild a Control Room pool's live dive from the server's copy (wherever a pool lands on a dive it didn't watch all of: load, reconnect, a pick-up from history, an undone finalise, a short panel before Skip; takes referee calls and re-dive set-asides made on other devices, keeps only what came in live after the read went out) | `restoreLiveScores(pool, dive, n, { since: liveMark(pool) })` fed by `GET /api/events/:id/dive-panel`, called through `restoreLiveDive` in `ControlViewV2.vue`; the read, shared with the judge's `/dive-scores` and the spectator `get_active_diver` ack, is `storedDiveScores(db, dive, { withJudgeIds })` (judge ids only for the Control Room; the spectator ack goes to anonymous sockets) | `src/composables/useLivePools.js`, `routes/control-room.js`, `lib/dive-scores.js` |
| Close a referee sign-off request, any way it stops being open (answered by banner, notification, code or at the laptop; withdrawn by Cancel; replaced; the order signed off another way, which closes every request still out for the event; answered after it ran out or once the order no longer needs it). Retires its notification in the same statement so the referee's banner can't come back; follow it with `announceSignoffClosed` so their devices drop it. A path that signs the order off closes the requests first, then updates the event (the lock order respond takes) | `closeSignoffRequests(db, { eventId, requestId, refereeId, status, method })` / `expirePendingSignoffs(db, eventId)` / `announceSignoffClosed(push, rows, decision, byUserId)` | `routes/control-room-signoff.js` |
| A link that opens a referee sign-off request (the Control Room on its event, with the request's Approve / Deny banner on top; a link without the event lands on "No event selected"; a handoff-code request, which has no banner, goes to `/sign-off-codes`). Don't read a missing notification as a closed request: `showSignoff` in `usePush` asks the request itself | `signoffLink({ event_id, request_id, by_code })` | `src/lib/signoffLink.js` (the notification's `action_url` in `routes/control-room-signoff.js` is the same shape) |
| Is a referee sign-off request still live? (a `pending` row stays `pending` after its five minutes run out, nothing flips it; any read that means "waiting on the referee" goes through these, `test/signoff-sql.test.js` fails on a hand-written `status = 'pending'` read) | `liveSignoffRequest(alias)` / `lapsedSignoffRequest(alias)`; the per-event `pending_signoff` CTE for readiness, `pendingSignoffCte({ events })` | `lib/signoff-sql.js` |
| Computed dive points (server) | `calc_event_dive_points(...)` SQL function | `init.sql` |
| Auth-aware fetch with auto-redirect on 401 | `auth.apiFetch(url, opts)` | `src/stores/auth.js` |
| Stale-while-revalidate fetch | `cachedFetch(url, opts, { onUpdate })` | `src/lib/idbCache.js` |
| Wipe per-user IndexedDB cache | `idbClear()` | `src/lib/idbCache.js` |
| Trim & tag judges' scores (World Aquatics rules) | `annotateJudgeRows(judges, n, eventType)` | `src/composables/useScoreTrim.js` |
| Bucket a score into a World Aquatics category | `scoreCategory(s)` | `src/composables/useScoreCategories.js` |
| Judge analytics — one row per (judge, dive) with kept-mean + drop flags | `JUDGE_PER_DIVE` CTE | `db/queries.js` |
| Instant tooltip (no native `title` lag) | `v-tip="…"` directive | `src/directives/tip.js` + `src/styles/app.css` |
| Shared frontend tokens and primitives | Design-system guide | `docs/design-system.md` + `src/styles/app.css` |
| "Does this person run this event?" (event_managers row, or admin of the club / region hosting its meet, or of the host club's region) | `isEventDelegate(eventId, userId)` | `lib/middleware.js` |
| Would this leave a claimed federation with no live org admin? (locks its admin rows, so call it inside the transaction before a delete, demotion, suspension or transfer; the sysadmin skips it; any new path that takes org_admin away goes through it too) | `orgAdminHold(client, orgId, userId)` + `lastOrgAdminRefusal(hold, { self })` for the 409 | `lib/admin-rows.js` |
| Role gate that also lets the event's delegates in | `requireRoleOrEventDelegate(roles, eventIdOf)` | `lib/middleware.js` |
| May this caller change a score by hand on this event? (manual entry, corrections, conflicts, dive-off results: the host club's / region's / org's meet managers, never another level; sysadmin always) | `scoreAuthority(db, eventId, user)` → `{ found, allowed, host }` / `canChangeEventScores(...)`; the 403 body is `scoreAuthorityRefusal(host)`; as a per-row SQL predicate, `scoreAuthoritySql({ userParam })` (the events list's `can_change_scores`) | `lib/middleware.js` |
| Meet routes open to club admins (then pin with `isMeetHostAdmin`) | `requireMeetEditorOrClubAdmin` / server.js `requireMeetOrClubEditor` | `lib/middleware.js` |
| Who reviews a role request (federation vs club-first) | `listForOrgAdmin` / `listForDelegate` / `delegateCanReview` / `reviewersFor` | `lib/role-requests.js` |
| The nearest level with someone live to ask about a member (org admins, else the member's club, its region, then the sysadmin), for any request a club can decide | `nearestReviewers(db, { orgId, memberId, clubCanDecide, except })` | `lib/role-requests.js` |
| Who sees, decides and hears about a guardian link request (org admins, or the child's club / region where there's no federation) | `listForOrgAdmin` / `listForDelegate` / `delegateCanReview` / `reviewersFor` / `notifyReviewers` / `notifyDecision` | `lib/guardian-requests.js` |
| Narrow a meet screen to a club admin's own meets (pass the org roles the screen admits on its own, e.g. `CONTROL_ROOM_ROLES`, so a referee who also admins a club isn't narrowed) | `useClubScope(screenRoles)` | `src/composables/useClubScope.js` + `club-scope-core.js` |
| Count-aware UI string (`counts.<base>_zero` … `_other`, one key per CLDR category; locale values can't use vue-i18n's `\|` plurals) | `usePlural().tn(base, n)` | `src/composables/usePlural.js` + `src/lib/plural.js` |
| "Couldn't load this" + Try again, for a failed fetch that must not read as an empty list or a permission refusal | `<LoadError @retry>` | `src/components/LoadError.vue` |
| May this diver be entered in this event? (the event's gender against the profile's, and its age group against the age on 31 December of the competition year, WA Part Four Article 1.8 / Article 13; a blank date of birth or gender refuses and says where to add it; Open or an unparsed label skips the age check). Every path that writes a `competitor_dive_lists` row for a new diver asks it, and the pickers (`GET /api/events` `entry_eligibility`, `GET /api/orgs/:id/divers?event_id=`, the coach dive-list read) carry the same verdict. A new entry path calls `assertEligible` inside its transaction; a new picker calls `checkEntryEligibility` and keeps `gender` / `date_of_birth` off the wire | `checkEntryEligibility({ event, diver })` / `assertEligible(db, event, userIds, { selfId })` / `EVENT_ELIGIBILITY_COLUMNS` | `lib/entry-eligibility.js` |
| Date of birth / gender off the wire (signup, `PUT /api/users/me/details`, the User Manager drawer) | `dateOfBirthError(dob, { required })` / `genderError(g, { required })` | `lib/account-rules.js` |
| Is a custom dive's DD inside the official range for its height? (min..max DD of the core rows there, or of every core row where a height has none; checked on create/edit and on every dive-list path) | `customDdError(db, { height, dd })` / `customDivesOutOfRange(db, diveIds)`; SPA copy `officialDdRanges` / `ddRangeFor` | `lib/custom-dive-dd.js`, `src/lib/ddRange.js` |
| ISO country list (server validation + signup picker) | `countryByCode(a3)` / `countryFromStored(dbCode)` / `countries.json` | `lib/countries.js` |
| What a diver represents in an event (country / state / club code) | `event_rep_code(event_id, user_id, home_country)` SQL function | `migrations/090_representation.sql`, `095_team_rep_code.sql` |
| Those codes for everyone on an event, one call per person (for lists that repeat a diver per round or per dive) | `eventRepCodesCte()` | `lib/scoring-sql.js` |
| The club / region / country ids an entry resolves to (snapshot first, partner snapshot next) | `event_rep_ids(event_id, user_id)` SQL function | `migrations/095_team_rep_code.sql` |
| What a team represents in an event (the code its divers share, else the team org's country) | `event_team_rep_code(event_id, team_id)` SQL function | `migrations/095_team_rep_code.sql` |
| Team-event standings rows (scoreboard, recap, results.pdf) | `teamStandingsCte()` | `lib/scoring-sql.js` |
| Should the meet / event fee editors mount (payments on + org_admin or meet_manager) | `useCanEditFees()` | `src/composables/useCanEditFees.js` |
| "After signing up" panel (address, resend with cooldown, sign-in link) | `<CheckInboxPanel>` | `src/components/CheckInboxPanel.vue` |
| Built-in regions per country, copy them into an org | `catalogFor(a3)` / `materializeRegions(db, orgId, a3)` / `regions.json` | `lib/regions.js` |
| Approve/reject list for club and region admin pages | `<RoleRequestQueue>` | `src/components/RoleRequestQueue.vue` |
| Claims lifecycle (open, activate, vote, decide, revoke, sweep) | `lib/claims.js` | `lib/claims.js` |
| New clubs under a federation: needs approval?, put forward, approve / reject, activate on claim revoke, the auto-join setting | `needsApproval` / `submitForUser` / `approve` / `reject` / `activateAllPending` / `setAutoApprove` | `lib/club-approvals.js` |
| Send a notice in-app and by email in one go (claims, club approvals) | `deliver(deps, notes, { path })` + `sendNoticeEmail` | `lib/notices.js` + `lib/email.js` |
| Sysadmin-tunable numeric settings (claim vote rules) | `getAll` / `describeAll` / `set` | `lib/platform-settings.js` |
| The support address (Reply-To on mail, "contact support" in messages; SPA reads `GET /api/public-config`) | `supportEmail()` / `supportContact()` | `lib/support.js` |
| What a suspended account is told (login and verifyToken; club admin in unclaimed countries) | `suspendedAccountMessage(claimState)` | `lib/support.js` |
| Username / password / email / free-text rules (signup, password change and reset, junior handover) | `USERNAME_RE` / `validatePassword(pw)` / `EMAIL_RE` / `safeText(s, max)` | `lib/account-rules.js` |
| Junior profiles (under 13): who may add, see, manage, confirm; confirm a pending one; who reads a child's notifications; is this profile hidden from this viewer | `relationsFor` / `startsActive` / `juniorFor` (with `.rights`) / `activate` / `noticeRedirects` / `profileHiddenFrom`; SQL `underAgeSql(alias)` / `lookedAfterSql(u, jp)` | `lib/juniors.js` |

If you write the third copy of any of these, **stop and consolidate** into
a helper. The repo has bled time on duplicated patterns.

---

## API response shapes

JSDoc `@typedef`s for the half-dozen shapes the frontend reads from the
API live in `src/types.js`. Reference them via:

```js
/** @type {import('@/types').DiverProfile} */
```

When you change a response, update `src/types.js` in the same commit so
TypeScript-aware editors flag the consumers.

---

## Things that have bitten previous sessions

A non-exhaustive list of "the bug came back because the next agent didn't
know X":

1. **`recent_form` / `placings` / `streak` / `year_over_year` rank against
   the FULL field of competitors, not the diver alone.** The temptation
   is to feed `RANK()` a CTE that's already filtered to the diver, which
   silently makes every meet rank 1st-of-1. Use `FULL_FIELD_RANKING`
   from `db/queries.js`: it ranks the whole field (the teams, in a team
   event) and its `ranked` CTE hands back just the diver's rows.
   The analytics endpoint reads it once (the `ranked_events` query) and
   cuts all four widgets from that read, so don't add a second copy.
2. **The World Aquatics category boundaries are duplicated.** Source of truth is
   `src/composables/useScoreCategories.js`; the test mirror at
   `test/syntax.test.js` is intentional and detects drift in the
   composable. Don't add a third copy.
3. **The trim algorithm is duplicated.** Source of truth is
   `src/composables/useScoreTrim.js`. If you need to tag judges' scores
   as kept/dropped client-side, import that.
4. **`JWT_SECRET` must be set in `.env` and ≥ 32 chars in production.** The
   server boots with a warning at < 32 chars and refuses to boot at all
   if the secret is missing or the placeholder. PM2 will crash-loop and
   Cloudflare will return 502 — see commit `ba83226` for the diagnosis.
5. **`helmet` is a runtime dependency.** If a deploy didn't run
   `npm install`, the server crashes on require. Always
   `git pull && npm install && pm2 restart`.
6. **Modal pattern — wrap `BaseModal`.** New dialogs wrap
   `src/components/BaseModal.vue` (Teleport + the `.lb-backdrop`/`.lb-modal`
   frame + `role=dialog`/`aria-modal`, focus-trap, Esc-to-close,
   focus-restore) with `<ModalHeader>` for the header — don't hand-roll a
   `.lb-*` frame. BaseModal supports both `v-if` and always-mounted
   (`:open`) consumers, takes a `max-width` prop, and does NOT own
   scroll-lock (the parent refcounts `useBodyScrollLock`). The 7 control
   modals were migrated onto it in the meet-day redesign (P2) and the
   Manager dialogs in P10. The global `.lb-*` frame rules were re-homed
   from `ControlView.css` to `src/styles/lb-modal.css` (imported in
   `main.js`), so every BaseModal consumer is styled. **Control Room view:**
   `/control` serves the Stage-Rail `ControlViewV2.vue` — now the only
   Control Room. The legacy all-in-one `ControlView.vue` (+ `.css`) and the
   `VITE_CONTROL_V2` build flag were removed at cutover; `control-v2-*.spec.js`
   is the full Control Room suite.
   Historical hand-rolled pattern: commit `e45c227`.
7. **The IndexedDB cache is keyed per-user.** Don't write a frontend that
   bypasses `cachedFetch` for a sensitive endpoint without thinking about
   the leak window between user A logout and user B login.
8. **"Port 3000 isn't public" protects nothing on the live box.** The
   Cloudflare Tunnel forwards every path of divinghq.app to the app, so
   an endpoint meant for the box only (like `/metrics`, which was public
   for a while because of this) has to tell tunnel traffic apart itself.
   Cloudflare stamps `cf-ray` / `cf-connecting-ip` on everything it
   forwards; `lib/metrics-access.js` shows the pattern.

---

## When you change X, also check Y

A non-exhaustive checklist:

| If you change… | Also check… |
|---|---|
| `users` table columns | `routes/auth.js` (the SELECTs that build the JWT payload), `src/types.js`, `init.sql` + a new `migrations/0NN_*.sql` |
| Super Final endpoints (`/seed-h2h`, `/seed-semi`, `/seed-final`, `/super-final/*`, `/dive-offs`, `/synchro-reserve-pool`) | `docs/2026.03.05-…-Super-Final…pdf` Appendix 3 (re-quote the rule, don't paraphrase), `routes/events/*.js` (`super-final-seeding.js`, `super-final-bridge.js`, `dive-offs.js`, `reserves.js`), `src/views/ManagerView.vue`, `src/views/ControlViewV2.vue` + `src/components/control/SuperFinalPanels.vue`, `test/e2e/super-final-*.spec.js` |
| The JWT payload shape | Every `req.user.X` reference in `server.js` (grep), `src/stores/auth.js`'s `user` computed |
| A `/api/...` response shape | `src/types.js`, every consumer view (grep for the URL) |
| A SQL function | `init.sql`, all migrations that touch it, `test/calc.test.js` if there's a closed-form test |
| A new table that points at users, orgs, clubs, meets or events (above all with `ON DELETE RESTRICT`, or with no FK at all, like the audit and record history tables) | `CLEANUP_STEPS` in `scripts/rehearsal.js`, the production rehearsal kit (`docs/rehearsal.md`). Its cleanup deletes one throwaway org and the accounts it seeded on the live database, so a RESTRICT it doesn't know about makes it fail, and a FK-less column it doesn't know about leaves rows behind. A table that puts a user into somebody else's event or team (cascading off `users`) also belongs in the `elsewhere` check in `collect()`, or cleanup would cascade real results away. `test/rehearsal.integration.test.js` checks what's left |
| `KNOWN_WIDGETS` (diver) | `WIDGET_CATALOG` in `src/views/DiverProfileView.vue` |
| `KNOWN_WIDGETS` in `routes/judge-analytics.js` | `JUDGE_WIDGET_CATALOG` in `src/views/JudgeProfileView.vue` |
| Record scopes, record columns, or who sets a record | `lib/records.js` (`RECORD_TABLES`, `checkAndApplyRecords`, the `GET /api/records` UNION, `eventRecordMarks`), `record_gender()` (migration 094), `scripts/rebuild-records.js` (replays with the same rules), `src/views/RecordsView.vue`, the scoreboard chip (`src/lib/recordMarks.js`, `RecordChip.vue`), `record_broken` in `docs/socket-events.md`, `src/types.js` (`RecordRow`, `ScoreboardRecordMark`), and the Records section of `src/guide/content/admin-tasks.md` |
| The `GET /api/ops/status` shape, or the state files behind it | the contract in `routes/ops-status.js`, `src/types.js` (`OpsStatus`), `lib/ops-state.js`, the writers (`scripts/ops/*.sh`, `deploy.sh`), `ops/backups/README.md`, and above all `ops/watch/src/evaluate.js`: the external watcher reads every field (its `OpsStatus` typedef mirrors the contract), so a renamed field turns into a silent blind spot. `test/watch-evaluate.test.js` builds the body it expects. |
| A socket event | its gate (`guardControl` / `socketCanManageEvent`, or an explicit check), every consumer (`socket.on('eventName')` grep), `docs/socket-events.md` (`test/socket-events-doc.test.js` fails if it's missing) |
| Anything in `src/composables/` | The handful of consumers, since composables aren't auto-typed |
| The `<head>` of `index.html` (canonical, `og:*`, `twitter:*`) | `lib/spa-shell.js` rewrites the canonical link and `og:url` per request by matching those tags as written; `test/spa-shell.test.js` pins it |
| Guide topics in `src/guide/topics.js`, or a new public page | `public/sitemap.xml` (the test fails when a topic is missing) and a `meta.titleKey` on the route for its tab title (`src/lib/pageTitle.js`) |
| What data is collected, who can see it, or a new third-party service | `docs/privacy-policy.md` (served live at `/privacy` by `LegalView.vue`, so it ships with the next deploy; update the "Last updated" date) and, for rules of use, `docs/terms-of-service.md` (`/terms`) |
| A user-visible feature, screen, or role capability (e.g. coach phases, scheduler, broadcast modes) | `src/views/GuideView.vue` — the in-app `/guide` primer should still describe what each role does. Linked from the dashboard top menu, footer, sign-in page, and home hero. Most prose is hardcoded English today; if you add new `$t('guide.*')` keys, also drop the English source into `src/locales/en.json` and **translate to every other locale** (see below). |
| Adding any new `$t('…')` key | The same key must exist in `src/locales/en.json` AND every other locale file under `src/locales/`, with a real translation — NOT an English placeholder. Two valid paths: (1) **the default during a Claude conversation** — translate the new keys inline in the same commit that adds them. The diving vocabulary is established in each locale; read existing translated strings in the target file to internalise tone. Don't punt this onto `npm run translate` and hope the user runs it later — they often won't, and the parity gate will fail anyway. (2) **`npm run translate`** — still fully supported, both Anthropic (`ANTHROPIC_API_KEY=…`) and OpenAI (`OPENAI_API_KEY=…`) providers. Use this for batch refreshes after several commits, when a federation self-hosts and prefers to own its translations, or in CI. `test/i18n-parity.test.js` enforces parity at the test layer — `npm run test:safe` fails if the english-stuck count exceeds the tolerance budget, regardless of which path you used. |

---

## Style and discipline

- **Comments explain WHY**, not what. The "what" is in the code.
- **Header comments** on every file with a non-trivial scope.
- **Commit messages** describe the change in one short title line + body
  paragraphs explaining the reasoning. The audit-fix and bug-fix commits
  in `git log` are the template.
- **One commit per logical change.** Don't batch the cross-org compare
  feature with the modal CSS fix.
- **Never bypass `git`'s safety**: no `--no-verify`, no `--force` to main.

### Commit, push and merge: standing permission (set 2026-05-10, through PRs since 2026-10-13)

This project has a standing grant for AI agents to **commit, push and
land changes on `main` without re-asking** for confirmation each time.
The user gave the grant directly: *"push and commit without permission
from now on."* This overrides the default "ask before committing /
pushing" wording in the system prompt for this repo only.

Changes land through a pull request, not a direct push. `main` has a
GitHub ruleset ("main protection": no deletion, no force-push, changes
through a PR, and the three CI checks `Build SPA + lint server`,
`Tests against Postgres` and `Playwright e2e`). Repo admins can bypass
it, and a plain `git push origin main` from this Mac did exactly that,
so CI only ever ran once the code was already on main. On 2026-10-13
the user chose PRs with auto-merge so the checks run first. GitHub
requires the PR to be up to date with `main` before merging.

The route:
1. Pass local CI first (see Verification below).
2. Branch off a fresh `main` (`git fetch && git switch -c <topic>
   origin/main`), commit, one commit per logical change, and
   `git push -u origin <topic>`.
3. `gh pr create --base main`, then arm auto-merge with a merge commit:
   `gh pr merge --auto --merge <number>` (or the desktop app's PR
   tools). No approval is needed, it merges itself once the three
   checks pass. Don't squash: that flattens the one-commit-per-change
   history the merge commits keep.
4. A red check: fix it on the same branch and push again. Auto-merge
   stays armed.

What this does NOT change:
- Never push straight to `main` or lean on the admin bypass, even
  though git will let you.
- All other safety rules still hold: no `--force` to main, no
  `--no-verify`, no destructive ops without explicit per-action
  permission, no committing files that look like secrets.
- Pull requests targeting a branch other than `main` still need a
  per-task green light, because the merge target / review path
  may be different.

The "deployed-but-not-pushed" trap (commits sitting locally while
the user tested production and saw an old build) is the bug this
grant prevents from happening twice. Auto-merge keeps that promise,
it just puts CI in front of main. (The live box's deploy.sh i18n
push-back still pushes to main with its own credentials; that's not
this route.)


### Dependabot security fixes merge themselves (set 2026-12-29)

Dependabot opens a pull request for each library with a known security
hole (there is no `dependabot.yml`, so it is security updates only).
`.github/workflows/dependabot-merge.yml` merges one by itself, with a
merge commit, and then starts CI on `main`, because a merge made by a
workflow does not start one. It runs when CI finishes on a Dependabot
pull request and once a day (03:17 Sydney) over any still open.

It merges only when all of this holds, and otherwise leaves the request
open and says why in the run summary:

- one signed Dependabot commit, nothing pushed on top, only
  `package.json` and lock files changed;
- every library moves by a patch or minor version (`tar` 7 to 8 was a
  major jump and would have been left for a person; so is a 0.x minor);
- every new version has been on npm for 3 days (`MIN_AGE_DAYS`), since a
  hijacked release is usually pulled within that time. A newer one
  waits for the daily run;
- GitHub reports the request ready: the three checks passed and it is
  up to date with `main`. A request that fell behind waits for
  Dependabot to rebase it.

The rules and their tests are `.github/scripts/dependabot_merge.py` and
`test_dependabot_merge.py`; the workflow runs the tests before every
decision. `gh workflow run dependabot-merge.yml -f pr=<number>` says
what it would do with a request and never merges.

Two things it does not do. It does not deploy: `deploy.sh` is still run
by hand on the box. And it cannot fix what Dependabot cannot: when the
alert list has entries with no pull request (the `vue-i18n` ones in
December 2026 needed a hand-made bump and a bundle-size ceiling), that
is still a person's or an agent's job.

---

## When in doubt

- Run `npm run lint` (just `node --check server.js` today, but it catches
  things).
- Run `npm test` — the syntax suite is fast and catches schema drift.
- Run `npm run build` if you touched any `.vue` file.

If something feels off and you can't find it in this file, that's the
signal to **read the code and then update this file** so the next agent
finds it on the first pass.

---

## Tooltips: always use `v-tip`, never `title=`

The native `title` attribute has a hard-coded ~500ms+ delay before
the browser shows its bubble. On busy pages (scoreboard with
hundreds of chips, control room icon strips, manager grids) that
delay is what reads as "the page feels slow."

**Use `v-tip="…"` instead.** The directive (defined in
`src/directives/tip.js`, registered globally in `src/main.js`)
sets `data-tip` and `aria-label` on the host element and drops
the native `title`. The matching `[data-tip]::after` rule in
`src/styles/app.css` renders the bubble on the very first hover
frame.

Migration patterns:

```vue
<!-- Static text -->
<button title="Refresh">↻</button>          <!-- ❌ slow -->
<button v-tip="'Refresh'">↻</button>         <!-- ✅ instant -->

<!-- Dynamic expression -->
<span :title="judge.name + ' ' + judge.country" /> <!-- ❌ slow -->
<span v-tip="`${judge.name} ${judge.country}`" />  <!-- ✅ instant -->
```

The bubble supports multi-line tooltips via `\n` in the value
(CSS `white-space: pre-line`):

```vue
<span v-tip="`J3 — Maria Schmidt · GER\nClick to open analysis`">
  7.5
</span>
```

If you ever need a native `title` (rare — e.g. a `<abbr>` whose
expansion is for assistive tech only), use `title=` directly and
add a comment explaining why. The default expectation is `v-tip`.

---

## Claude Preview: live UI verification

`.claude/launch.json` is committed to the repo (the only file
under `.claude/` that is — see `.gitignore`). It declares a
preview-server config (`scoreboard-preview`) that the Browser
pane's `preview_start` tool uses to spin up a real Chrome
rendering the SPA against the test DB (web push is blanked in
it, like every other test harness):

```bash
PORT=3097 \
RATE_LIMIT_DISABLED=true \
APP_BASE_URL=http://127.0.0.1:3097 \
DB_DATABASE=divinghq_test \
JWT_SECRET=local-test-secret-do-not-use-in-prod-aaaaa \
  node server.js
```

Useful for verifying any change that's "did the tooltip / chip /
modal / animation actually render right" — Playwright runs
headless, so a screenshot from the Browser pane is the right
tool when the question is visual rather than behavioural.

A typical agent loop:

1. Edit a Vue file.
2. `preview_start` with the config name `scoreboard-preview`.
3. `navigate` to the page under test (`/scoreboard/<id>`).
4. A `computer` screenshot, or `read_page` / `javascript_tool`
   to inspect what rendered.
5. `computer` clicks to drive interactions.
6. `preview_stop` when done.

(The tool names are the ones the desktop app exposes today, under
`mcp__Claude_Browser__*`. They've been renamed before, so go by
what your session lists.)

Don't replace Playwright e2e with this — Playwright is the
contract. Preview is the "did that look right?" loop while
iterating.

---

## Verification: run CI locally before pushing

**Workflow rule (set 2026-05-09):** every change has to pass the
test suite **on the local Mac** before it gets pushed. Don't rely
on the GitHub Actions round-trip — push-then-watch-CI is a 15-minute
loop that hides bugs behind merge commits and is twice as slow as
running locally.

Project lives at `~/Code/DivingHQ` (local disk, not Google
Drive — an earlier copy on Drive caused 2-5 min Node module-load
hangs). Cold boot is ~1 second; full local-CI cycle is ~3 min.

The fast local verification wrapper is:

```bash
npm run verify:local
```

It runs `npm run lint`, `npm run build`, and `npm run test:safe`
in sequence. To append a focused Playwright check, pass `--e2e`
followed by normal Playwright args:

```bash
npm run verify:local -- --e2e test/e2e/authz-privileged-writes.spec.js --project=chromium
```

The local equivalent of `.github/workflows/ci.yml`:

```bash
# 1. Lint + build (fast, no DB) — sub-second.
npm run lint
npm run build

# 2. Integration tests (requires Postgres at $DB_DATABASE,
#    default divinghq_test). Boots server.js in-process.
DB_DATABASE=divinghq_test \
  JWT_SECRET=local-test-secret-do-not-use-in-prod-aaaaa \
  npm test

# 3. Pull requests and manual runs use all Playwright projects (Chromium,
#    Firefox, mobile Chrome, and mobile Safari). Pushes to main skip Playwright
#    only when scripts/ci-playwright.js verifies a successful PR run on the
#    identical tree. Direct pushes still run it. Playwright boots its own server
#    on :3097 via webServer config; reuses if one's already
#    running. RATE_LIMIT_DISABLED=true is REQUIRED — the e2e
#    suite hits auth from 127.0.0.1 enough times to trip the
#    20/15min default limiter and 429 every login. The
#    playwright.config.js webServer.env already sets it for the
#    auto-spawned server, but if you pre-boot, set it yourself.
PORT=3097 RATE_LIMIT_DISABLED=true APP_BASE_URL=http://127.0.0.1:3097 \
  node server.js &
DB_DATABASE=divinghq_test E2E_HIGHLIGHT=0 npx playwright test
```

A change is "ready to push" only after all three are green.
