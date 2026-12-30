const { recipientText, serviceText } = require('./lib/service-copy.js');
// =============================================================
// DIVING APP: SERVER v2
// Express + Socket.IO + PostgreSQL
// Multi-tenant RBAC with org-scoped roles
//
// AGENT NAVIGATION
// ----------------
// Each section is tagged with [SECTION: NAME] so an agent can jump
// to it via Cmd-F / grep. Order below mirrors the file's reading
// flow top-to-bottom. Read AGENTS.md alongside this file for the
// invariants (JWT shape, sysadmin bypass, org-resource cross-checks).
//
//   [SECTION: BOOTSTRAP]              app + io setup, helmet, limiters
//   [SECTION: EMAIL]                  pointer to lib/email.js, then the
//                                     SPA shell, robots/sitemap, static dist
//   [SECTION: DB POOL & JWT_SECRET]   pool config, fail-closed secret
//   [SECTION: MIDDLEWARE]             feature flags + everything pulled out
//                                     of lib/middleware.js
//   [SECTION: MAINTENANCE GATE]       read-only lockdown for non-sysadmins
//   [SECTION: LIVE STATE]             activeDivers / meetHolds (lib/live-state)
//   [SECTION: TOKEN PAYLOAD]          buildTokenPayload (JWT shape)
//   [SECTION: ROUTES: HEALTH]         /api/health, /api/ops/status, /metrics
//   [SECTION: ROUTES: AUTH]           routes/auth.js
//   [SECTION: ROUTES: ORGANISATIONS]  /api/orgs/*, /api/clubs/*
//   [SECTION: ROUTES: PAYMENTS]       fees, checkout, refunds, payouts, webhook
//   [SECTION: ROUTES: TEAMS]          /api/teams/*, /api/events/:id/teams
//   [SECTION: ROUTES: COACH]          /api/coach/*
//   [SECTION: ROUTES: CLASSES]        club-private training classes
//   [SECTION: ROUTES: VENUE]          /api/venue/scoreboard-state/:event_id
//   [SECTION: ROUTES: USERS]          /api/users/*, /api/role-requests/*,
//                                     then /api/juniors/* (routes/juniors.js)
//   [SECTION: ROUTES: MEETS]          /api/meets/*
//   [SECTION: ROUTES: SESSIONS]       /api/meets/:id/sessions, schedule.ics
//   [SECTION: ROUTES: EVENTS]         /api/events (CRUD + status)
//   [SECTION: ROUTES: EVENT STAFF]    event managers, judge panels
//   [SECTION: ROUTES: CONTROL ROOM]   /api/events/:id/roster + reorder + DNS
//   [SECTION: ROUTES: SCOREBOARD]     /api/scoreboard/:eventId, /leaderboard
//   [SECTION: ROUTES: SCORE CORRECTION] PUT /api/scores/:id, score audit
//   [SECTION: ROUTES: DASHBOARD]      /api/dashboard bundle
//   [SECTION: ROUTES: AUDIT]          /api/audit/*
//   [SECTION: ROUTES: DIVE TEMPLATES] /api/dive-list-templates/*, then the
//                                     conflict, late-arrival and manual-score
//                                     mounts
//   [SECTION: ROUTES: COMPETITOR]     /api/competitor/submit-list
//   [SECTION: ROUTES: DIVE DIRECTORY] /api/dive-directory
//   [SECTION: ROUTES: DIVER PROFILE]  /api/divers/:id/profile, /analytics
//   [SECTION: ROUTES: JUDGE ANALYTICS] /api/judges/:id/*
//   [SECTION: RECORDS]                /api/records (lib/records.js)
//   [SECTION: SOCKET ENGINE]          routes/socket.js (submit_score,
//                                     referee_*, meet_hold, set_active_diver)
//   [SECTION: ROUTES: WEB PUSH]       /api/push/*, /api/notifications/*
//   [SECTION: ROUTES: ARCHIVE]        /api/archive, DiveRecorder archive
//   [SECTION: ROUTES: PDF EXPORT]     PDFs + results CSV
//   [SECTION: ROUTES: JUDGE RANKING]  "as if one judge scored" analysis
//   [SECTION: ROUTES: PUBLIC PROFILE] /api/public/divers/*, /diver/*
//   [SECTION: SPA FALLBACK]           history-API rewrite + final 404
//   [SECTION: START]                  bootChecks, server.listen (skipped
//                                     under require())
// =============================================================

const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");
const { Pool } = require("pg");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const bcrypt = require("bcrypt");
const rateLimit = require("express-rate-limit");
const { limitRoutes } = require("./lib/scoped-limiter");
require("dotenv").config();

const logger = require("./lib/logger");
const metrics = require("./lib/metrics");

const CORS_ORIGIN = process.env.CORS_ORIGIN || "http://localhost:3000";

// Refuse to boot a production deployment with a wildcard CORS origin.
// '*' gets passed straight to both the Express cors middleware and
// the Socket.IO server below, which would let any website script the
// API/socket using a victim's credentials.
// Same fail-closed posture as the JWT_SECRET check further down, dev
// still works fine (NODE_ENV unset) for local wildcard setups.
if (process.env.NODE_ENV === "production" && CORS_ORIGIN === "*") {
  console.error(
    "FATAL: CORS_ORIGIN must not be '*' in production — set it to the app's public origin. Refusing to start.",
  );
  process.exit(1);
}

// [SECTION: BOOTSTRAP]
const app = express();

// Time every request and emit a Prometheus histogram + counter.
// Mounted FIRST so it captures even helmet/cors short-circuits.
app.use(metrics.httpMetricsMiddleware);
// Rolling 15-minute tally of responses and 5xx for GET /api/ops/status.
// Up here next to the metrics timer for the same reason, so a request
// that helmet, cors or the body parser turns away still counts.
const requestWindow = require("./lib/request-window").createRequestWindow({ minutes: 15 });
app.use(requestWindow.middleware);

// Trust the immediate reverse proxy (Cloudflare / Nginx / etc).
// Without this:
//   * express-rate-limit warns "X-Forwarded-For is set but trust
//     proxy is false" on every request and rate-limits all users
//     by the proxy IP (= one shared bucket).
//   * req.ip is the proxy address, not the real client.
// `1` trusts ONE hop, which is exactly what we want behind a single
// edge proxy. Override via TRUST_PROXY env if you need more hops
// (or set to 'false' for a no-proxy setup). lib/trust-proxy.js reads it
// for the socket layer too, so the two agree on what a client's IP is.
app.set("trust proxy", require("./lib/trust-proxy").expressTrustProxy());

const server = http.createServer(app);
// credentials: true so the browser sends the httpOnly session cookie
// on the WebSocket handshake (and on cross-origin XHR if CORS_ORIGIN is
// a real origin). With credentials on, the origin can never be "*",
// since the production guard above already enforces that.
const io = new Server(server, { cors: { origin: CORS_ORIGIN, credentials: true } });

// Standard HTTP-security headers. The SPA is served via the same
// origin as the API, so one CSP covers both.
//
// We start from helmet's default CSP (default-src 'self', object-src
// 'none', script-src 'self', style-src 'self' https: 'unsafe-inline',
// frame-ancestors 'self', etc.) and override the few directives the
// app actually needs:
//
//   * connect-src: adds ws:/wss: so Socket.IO upgrades aren't
//     blocked (helmet's default-src 'self' only covers HTTP fetches).
//   * img-src: adds blob: alongside data: + 'self' for the
//     sharp-rendered OG cards and QR data URIs.
//
// The Vite build emits no inline <script> tags. The only inline
// element in dist/index.html is a <link rel="stylesheet">, so
// strict script-src 'self' works fine without a nonce or hash list.
// In test mode (RATE_LIMIT_DISABLED=true), drop the
// upgrade-insecure-requests CSP directive. Production is unaffected.
//
// Why: the local Playwright webServer only listens on HTTP, but
// WebKit obeys upgrade-insecure-requests and silently rewrites
// every asset URL from http://127.0.0.1:3097 to https://..., which
// then fails with a TLS error and the SPA never mounts. Chromium has
// a localhost exemption so the existing chromium tests aren't
// affected, kinda annoying but WebKit doesn't play along. Keeping
// the directive disabled in production-style runs (where HTTPS is
// real and the upgrade is a no-op) avoids the routing complexity
// that would otherwise be needed in test/e2e/mobile-safari.spec.js.
const cspDirectives = {
  "connect-src": ["'self'", "ws:", "wss:"],
  "img-src": ["'self'", "data:", "blob:"],
};
if (process.env.RATE_LIMIT_DISABLED === "true") {
  cspDirectives["upgrade-insecure-requests"] = null;
}
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: cspDirectives,
  },
  // Heads up: skip HSTS in test mode too, same reason. HSTS would
  // make WebKit upgrade on subsequent visits even with CSP
  // disabled.
  strictTransportSecurity: process.env.RATE_LIMIT_DISABLED !== "true",
  crossOriginEmbedderPolicy: false,
}));
// credentials: true so the browser attaches the httpOnly session
// cookie to API requests. Requires an explicit CORS_ORIGIN (never "*"),
// which the production boot guard above enforces.
app.use(cors({ origin: CORS_ORIGIN, credentials: true }));
// Parse cookies into req.cookies so the auth middleware can read the
// httpOnly session cookie (the JWT no longer rides the Authorization
// header for the SPA). Mounted before any route that authenticates.
app.use(cookieParser());
// Bound the JSON body size. The largest legitimate payload is the
// CSV roster import, which never gets close to 256kb, so anything
// bigger is either a bug or someone poking at the API.
//
// Stripe webhooks are the one exception: signature verification needs
// the untouched raw bytes, so /webhooks/stripe skips the JSON parser
// here and uses express.raw on its own route (see the mount below).
const jsonBodyParser = express.json({ limit: "256kb" });
app.use((req, res, next) =>
  req.path === "/webhooks/stripe" ? next() : jsonBodyParser(req, res, next),
);

// Keep the trailing slash for Express to check at the mount boundary.
// Consuming it here would skip nested routes such as /api/auth/2fa/status.
app.use(/^\/api\/(?:users|admin|auth|privacy|juniors|divers|guardians|coach|archive|dr-archive|records|scoreboard|public|venue|events\/[^/]+\/(?:history|roster|judge-ranking[^/]*|.*\.(?:pdf|csv))|meets\/[^/]+\/.*\.(?:pdf|csv))(?=\/|$)/i,
  (_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

// Migration 052: server-side i18n. Attaches req.t so any
// downstream handler can produce localized error messages,
// email subjects, and PDF column headers. Resolution order:
//   1. req.user.locale  (decoded by verifyToken further down the chain)
//   2. Accept-Language header
//   3. 'en' fallback
// Mounted before the routers so every handler sees req.t.
app.use(require("./lib/server-i18n").middleware());

// Rate-limit bypass for the e2e + integration suites. Both run
// every request from 127.0.0.1, which under the production
// settings (20 auth requests / 15 min / IP) trips the limiter
// after a handful of register/login calls and leaves the rest of
// the suite seeing 429s. Setting RATE_LIMIT_DISABLED=true in the
// test webServer env disables the limiters at module load, no
// effect on the deployed app since the env var stays unset there.
const RATE_LIMIT_DISABLED = process.env.RATE_LIMIT_DISABLED === "true";
const skipWhenDisabled = () => RATE_LIMIT_DISABLED;

// 20 requests / 15 min / IP for auth + password flows. Tight enough
// to slow brute-force, loose enough that a real user fat-fingering
// their password a couple of times isn't locked out.
//
// One bucket per flow, not one for the lot. It used to be a single
// instance counting every sign-in, successful or not, together with
// registration, verification and password resets. On meet morning the
// judges, referee, operators and coaches all sign in from the venue
// wifi (one NAT address, and 8h tokens mean more sign-ins mid-day), so
// the 21st official got "Too many attempts" and couldn't reach the
// keypad. Now a successful sign-in doesn't count at all; failed ones
// still do, which is the brute force this is for. The other flows keep
// counting every request (skipping successes there would make signup and
// verification-email spam free) but in buckets of their own, so a burst
// in one can't lock people out of another.
function createAuthLimiter({ skipSuccessfulRequests = false } = {}) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    message: () => ({ error: serviceText('Too many attempts, please try again in 15 minutes.') }),
    skip: skipWhenDisabled,
    skipSuccessfulRequests,
  });
}
// routes/auth.js mounts `authLimiter` on each of these. A path this map
// doesn't know about still gets limited, in a bucket of its own.
const AUTH_FLOW_OF = {
  "/api/auth/login": "login",
  "/api/auth/login/totp": "login",
  "/api/auth/register": "register",
  "/api/auth/register-org": "register",
  "/api/auth/verify-email": "verify",
  "/api/auth/resend-verification": "verify",
  "/api/auth/forgot-password": "password",
  "/api/auth/reset-password": "password",
  "/api/users/me/email/change-request": "email",
  "/api/auth/confirm-email-change": "email",
  "/api/auth/2fa/confirm": "twofa",
  "/api/auth/2fa/disable": "twofa",
};
const authLimiters = {
  login: createAuthLimiter({ skipSuccessfulRequests: true }),
  register: createAuthLimiter(),
  verify: createAuthLimiter(),
  password: createAuthLimiter(),
  email: createAuthLimiter(),
  twofa: createAuthLimiter(),
  other: createAuthLimiter(),
};
// Express routing ignores case and a trailing slash, so /API/auth/Login/
// reaches the login handler too. Look the bucket up the same way, or each
// spelling of the URL would buy a guesser a fresh budget in "other".
function authLimiter(req, res, next) {
  const p = req.path.toLowerCase().replace(/\/+$/, "");
  return authLimiters[AUTH_FLOW_OF[p] || "other"](req, res, next);
}

// Heavier limiter for the bulk-write endpoints (CSV roster import,
// dive-list submission). Mostly to prevent a logged-in but malicious
// user from looping these to lock tables.
const bulkWriteLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: () => ({ error: serviceText('Too many bulk-write attempts, please slow down.') }),
  skip: skipWhenDisabled,
});

// Export-class endpoints (PDF program / results, results.csv, the
// archive recap, OG-card render). These are anonymous-readable and
// individually expensive (PDFKit, sharp, multi-CTE aggregates), so
// without a limiter a single anonymous client can saturate the event
// loop with a few dozen RPS. Per-IP cap is intentionally generous so a
// federation kiosk legitimately downloading every program in the lobby
// still works.
//
// A fresh one per router, like createSearchLimiter below. It used to be
// one instance shared by the archive, PDF, judge-ranking and public
// profile routers, so 30 requests a minute from a venue's one public IP
// across all four ran every one of them out, and the archive listing is
// on every scoreboard page load.
function createExportLimiter({ limit = 30 } = {}) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: () => ({ error: serviceText('Too many export requests, please try again shortly.') }),
    skip: skipWhenDisabled,
  });
}

// The archive listing (/api/archive, /api/archive/clubs) is served from
// a 60s cache (lib/archive-cache.js) and every scoreboard visitor loads
// it, so it's nowhere near export-class. It still gets a ceiling, since
// a paged request (?limit/?before) skips the cache.
function createListingLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: () => ({ error: serviceText('Too many requests, please try again shortly.') }),
    skip: skipWhenDisabled,
  });
}

// Every limiter below is mounted through limitRoutes() so it only
// counts requests for the router it guards. A bare app.use(limiter,
// router) counts everything that passes that point in the stack,
// scoreboard polls and page loads included; lib/scoped-limiter.js has
// the story.
//
// Search-class read endpoints (diver search, paginated diver
// browse). Authenticated but every signed-in user can call them,
// which means a freshly-registered spectator can enumerate the
// federation roster at full speed without this. Use a fresh limiter
// per router mount; reusing one limiter object across unrelated
// routers makes a normal refresh in one feature spend quota for all
// the others and can surface a misleading "search requests" 429.
function createSearchLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: () => ({ error: serviceText('Too many search requests, please slow down.') }),
    skip: skipWhenDisabled,
  });
}

// =============================================================
// EMAIL
// [SECTION: EMAIL]
// =============================================================
// Every send-* helper lives in lib/email.js. Built lazily after
// the pool is ready (see below) so the factory has its dependency.

// The SPA shell, for "/" here and for every client-side route in the
// fallback at the bottom of this file. It goes through renderShell so the
// canonical link and og:url name the page actually requested, not the home
// page (see lib/spa-shell.js). "/" is answered before express.static, which
// would otherwise hand out dist/index.html untouched.
const {
  publicOrigin, renderShell, renderCrawlerFile, gatedGuideTopics, dropGatedGuidePages,
} = require("./lib/spa-shell");
const SPA_SHELL = path.join(__dirname, "dist", "index.html");
async function sendSpaShell(req, res, next) {
  try {
    const html = await require("node:fs").promises.readFile(SPA_SHELL, "utf8");
    res.set("Cache-Control", "no-cache");
    res.type("html").send(renderShell(html, { origin: publicOrigin(), path: req.path }));
  } catch (err) {
    next(err);
  }
}
app.get("/", sendSpaShell);
require("./lib/app-associations").installAppAssociations(app);

// Crawler files. Both name https://divinghq.app, so they go through
// renderCrawlerFile on the way out and a self-hosted copy points crawlers
// at its own APP_BASE_URL, same as the shell's canonical links. That's why
// they're answered here, ahead of the static mount: Vite copies public/
// into dist/, and express.static would hand that copy out untouched.
// public/ is the source, which also covers a server running without a
// fresh build (the test suite, a dev box). /robots.txt must never fall
// through to the SPA fallback, which answered crawlers with a 200 of HTML.
// Guide topics behind a feature flag leave the sitemap while it's off.
// Read once: which topics are gated only changes with a deploy.
let gatedGuide = [];
try {
  gatedGuide = gatedGuideTopics(require("node:fs").readFileSync(path.join(__dirname, "src", "guide", "topics.js"), "utf8"));
} catch (err) {
  console.warn("[sitemap] couldn't read src/guide/topics.js, listing every guide topic:", err.message);
}
for (const [file, type] of [["robots.txt", "text/plain"], ["sitemap.xml", "application/xml"]]) {
  app.get(`/${file}`, async (req, res, next) => {
    try {
      let text = await require("node:fs").promises.readFile(path.join(__dirname, "public", file), "utf8");
      if (file === "sitemap.xml") text = dropGatedGuidePages(text, gatedGuide, (k) => features.enabled(k));
      res.type(type).send(renderCrawlerFile(text, { origin: publicOrigin(), xml: type === "application/xml" }));
    } catch (err) {
      next(err);
    }
  });
}

// Serve the built Vue app (run `npm run build` before starting the server).
// Everything under /assets is a Vite output with a content hash in its
// name, so a URL there never changes what it points at. Browsers and the
// Cloudflare edge can keep those for a year without asking again. The
// rest of dist/ (index.html, sw.js, the manifest, icons) isn't hashed and
// keeps the default max-age=0 revalidation.
//
// A name that isn't on disk is a 404 right here (fallthrough: false hands
// it to the error handler at the bottom). It used to fall through to the
// SPA fallback and come back as index.html with a 200: a tab still on the
// previous build lazy-loading its old ManagerView-<hash>.js got a MIME
// error instead of a clean failure, and the service worker cached the
// HTML under the .js URL for good.
app.use("/assets", express.static(path.join(__dirname, "dist", "assets"), { immutable: true, maxAge: "1y", fallthrough: false }));
// Keep the install description in the selected language, including when
// it differs from the browser language. The default manifest stays static.
const appManifest = JSON.parse(require('node:fs').readFileSync(path.join(__dirname, 'public/manifest.webmanifest'), 'utf8'));
app.get('/manifest.webmanifest', (req, res, next) => {
  const lang = req.query.lang;
  if (!lang || !require('./lib/server-i18n').SUPPORTED.includes(lang)) return next();
  res.type('application/manifest+json').send({
    ...appManifest, lang,
    description: recipientText('Real-time diving competition scoring and results.', lang),
  });
});
app.use(express.static(path.join(__dirname, 'dist')))

// [SECTION: DB POOL & JWT_SECRET]
//
// Connection precedence:
//   1. DATABASE_URL  (preferred for hosted Postgres / single-string envs)
//   2. DB_*          (the app's documented vars in .env.example)
//   3. PG*           (libpq standard, used by CI's Postgres service)
//
// node-postgres falls back to libpq env vars when a config field is
// undefined, so the explicit DB_*-then-PG* coalesce below is mostly
// belt-and-braces, but it makes the precedence visible to anyone
// debugging a connection error.
// `application_name` is propagated to pg_stat_activity. Setting
// distinct values on the writer + reader pools lets an operator
// tell from a `SELECT application_name FROM pg_stat_activity`
// query which side of the wiring served any given connection.
// Handy when you're trying to verify read-replica routing.
const POOL_APP_NAME_WRITER = "dive-recorder-writer";
const POOL_APP_NAME_READER = "dive-recorder-reader";

// Explicit pool cap. node-postgres defaults to max 10, which the
// socket scoring path (routes/socket.js submit_score) shares with
// every HTTP route on this writer pool, so a single heavy fan-out
// (analytics, archive) could otherwise starve live scoring of
// connections. 20 is comfortable for a meet-day node, override via
// PG_POOL_MAX for constrained Postgres plans, worth double-checking
// the server-side max_connections when you raise it.
const PG_POOL_MAX = Number(process.env.PG_POOL_MAX) || 20;

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      application_name: POOL_APP_NAME_WRITER,
      max: PG_POOL_MAX,
    })
  : new Pool({
      user:     process.env.DB_USER     || process.env.PGUSER,
      host:     process.env.DB_HOST     || process.env.PGHOST,
      database: process.env.DB_DATABASE || process.env.PGDATABASE,
      password: process.env.DB_PASSWORD || process.env.PGPASSWORD,
      port:     process.env.DB_PORT     || process.env.PGPORT,
      application_name: POOL_APP_NAME_WRITER,
      max: PG_POOL_MAX,
    });

// -------------------------------------------------------------
// Optional read replica
// -------------------------------------------------------------
// When DATABASE_READ_URL is set, heavy read paths (analytics,
// archive listing, per-event recap) route to a Postgres streaming
// replica so they don't contend with live writes on the primary.
// Live-scoring reads (scoreboard, attendance, queue) intentionally
// stay on the primary. Replication lag (typically under 1s but
// variable) is fine for "what was the diver's PB last year" but
// not for "did my score just land?"
//
// Falls back to the primary when DATABASE_READ_URL isn't set, so
// single-node deployments keep working with no config change. The
// factory pattern means a route's code is identical regardless of
// whether the dep is the writer or a replica.
// Same explicit cap as the writer (PG_READ_POOL_MAX sizes the
// replica side independently, falls back to PG_POOL_MAX's value).
const readPool = process.env.DATABASE_READ_URL
  ? new Pool({
      connectionString: process.env.DATABASE_READ_URL,
      application_name: POOL_APP_NAME_READER,
      max: Number(process.env.PG_READ_POOL_MAX) || PG_POOL_MAX,
    })
  : pool;
if (readPool !== pool) {
  logger.info({ host: new URL(process.env.DATABASE_READ_URL).host },
    "read replica configured");
}

// Refuse to boot with no JWT secret or the well-known placeholder,
// either way tokens are trivially forgeable. Short secrets
// (< 32 chars) are a hard fail in production too: a brute-forceable
// secret means forgeable sessions, and that's not a "fix on your
// next pass" problem on a deployment serving real traffic. Dev
// keeps the warn-only behaviour so a local 12-20 char string
// doesn't block iteration.
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET === "change_this_secret_in_production") {
  console.error(
    "FATAL: JWT_SECRET must be set in the environment to a strong random value. Refusing to start.",
  );
  process.exit(1);
}
if (JWT_SECRET.length < 32) {
  if (process.env.NODE_ENV === "production") {
    console.error(
      `FATAL: JWT_SECRET is only ${JWT_SECRET.length} chars — production requires ≥32 random chars (short secrets are brute-forceable, which makes every session forgeable). Refusing to start.`,
    );
    process.exit(1);
  }
  console.warn(
    `[security] JWT_SECRET is only ${JWT_SECRET.length} chars. Rotate to ≥32 random chars when convenient — short secrets are easier to brute force.`,
  );
}
// How long a session survives with nobody using it. Sessions slide (see
// renewSessionCookie in lib/middleware.js), so in practice people stay
// signed in until they press Sign out. Revocation doesn't wait for this,
// token_version handles that.
const JWT_EXPIRY = process.env.JWT_EXPIRY || "90d";

// =============================================================
// MIDDLEWARE
// [SECTION: MIDDLEWARE]
//
// All middleware + security helpers live in lib/middleware.js so
// the auth/RBAC perimeter can be reviewed as a single unit. See
// AGENTS.md for the invariants. Don't add new gates inline here,
// add them to lib/middleware.js and re-export instead.
// =============================================================
// Feature flags (migration 085/086). Built here, before the middleware, so
// the socket auth gate can read the 'maintenance' flag live. Flags are loaded
// from the table in bootChecks() before we accept traffic; everything reads
// off (fail-closed) until then. Shared with the auth router, the payments
// wrapper, and the classes router further down.
const features = require("./lib/features")({ pool, logger });

const {
  verifyToken,
  optionalAuth,
  requireOrgRole,
  requireSystemAdmin,
  requireEventManager,
  requireRoleOrEventDelegate,
  requireMeetEditorOrClubAdmin,
  isEventDelegate,
  isMeetHostAdmin,
  scoreAuthority,
  requireClubAdmin,
  requireClubAdminOnly,
  ensureEventOrgGate,
  ensureEventPreMeet,
  isInSameOrg,
  socketRequireRole,
  socketCanManageEvent,
  socketMaintenanceBlocked,
  isValidScore,
  parseDateRange,
  bumpTokenVersion,
  bumpClaimsVersion,
  invalidateTokenVersion,
  isTokenVersionCurrent,
  sessionClaimsForSocket,
  refreshSocketSession,
  loadEventForEntries,
  requireTotpForPrivilegedRoles,
} = require("./lib/middleware")({
  pool,
  JWT_SECRET,
  isMaintenance: () => features.enabled("maintenance"),
  // Hoisted function declaration further down, safe to hand over here.
  buildTokenPayload,
  JWT_EXPIRY,
});

// Convenience aliases, defined once so a typo can't drift the
// role tuple across 20+ route mountings. Used throughout.
//
// Each is an array of middleware (Express accepts arrays anywhere
// a single function is accepted, so the call sites that take
// these as factory deps don't need to know). Privileged sessions also
// require a second factor in production, including delegated roles.
const requireMeetEditor = [
  requireOrgRole(["org_admin", "meet_manager"]),
  requireTotpForPrivilegedRoles,
];
const requireOrgAdmin = [
  requireOrgRole(["org_admin"]),
  requireTotpForPrivilegedRoles,
];
// Meet editors plus club admins (migration 087). Routes using this must
// still pin club admins to their own club's meets, see isMeetHostAdmin.
const requireMeetOrClubEditor = [
  requireMeetEditorOrClubAdmin,
  requireTotpForPrivilegedRoles,
];

// =============================================================
// MAINTENANCE MODE (lib/features 'maintenance')
// [SECTION: MAINTENANCE GATE]
// Global read-only lockdown. While the flag is on, any state-changing
// request from a non-sysadmin is refused, but reads, the scoreboard, admin
// sign-in, and the Stripe webhook stay live. Mounted here so it fronts every
// router below; the socket side is gated in lib/middleware too
// (socketMaintenanceBlocked, which socketRequireRole and
// socketCanManageEvent both run for every socket write).
//
// Reads are the overwhelming majority of traffic, so the fast path is a
// method + flag check before we spend anything decoding a token.
// =============================================================
const MAINTENANCE_SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
// Writes that must survive a lockdown. Signing in, so an admin can get in and
// lift it; logout; the health probe; and Stripe's webhook, which is
// unauthenticated, retried, and about money already in motion, not our users.
const MAINTENANCE_ALLOW_PREFIXES = [
  "/api/auth/login",
  "/api/auth/logout",
  "/api/push/native/revoke", // revoke-only cleanup remains available during maintenance
  "/api/health",
  "/webhooks/",
];
function maintenanceGate(req, res, next) {
  if (!features.enabled("maintenance")) return next();
  if (MAINTENANCE_SAFE_METHODS.has(req.method)) return next();
  if (MAINTENANCE_ALLOW_PREFIXES.some((p) => req.path.startsWith(p))) return next();
  // Decode a token if one's present (optionalAuth never rejects), then let
  // system admins through so they can actually do the maintenance.
  return optionalAuth(req, res, () => {
    if (req.user && req.user.is_system_admin) return next();
    return res.status(503).json({
      error: serviceText('DivingHQ is in maintenance mode. Changes are paused for a short while — please try again soon.'),
      code: "maintenance",
    });
  });
}
app.use(maintenanceGate);

// Email helpers, moved into lib/email.js. Factory takes the pool
// so the test runner can swap it. Every helper is best-effort and
// silently no-ops when CF_ACCOUNT_ID / CF_EMAIL_TOKEN arent set (dev-mode default).
const email = require("./lib/email")({ pool });
const {
  hashFingerprint,
  sendRoleDecisionEmail,
  sendPasswordResetEmail,
  sendVerifyEmailEmail,
  sendPasswordChangedEmail,
  sendEmailChangeVerify,
  sendEmailChangedNotice,
  sendWelcomeEmail,
  sendNewRoleRequestEmail,
  sendNewOrgRequestEmail,
  sendOrgDecisionEmail,
  sendEventStartedEmails,
  sendEventResultsEmails,
} = email;

// Scoreboard cache, a short-TTL bucket per eventId. The HTTP
// scoreboard route reads/writes via .get/.set; the socket
// submit_score handler and the HTTP score-correction handler
// both invalidate the bucket on commit so the next reader rebuilds.
// Without this, every connected scoreboard re-runs the same
// 7-table standings query after every single score event.
// Defined here (before any route mount) so both consumers can
// take it via dependency injection.
const scoreboardCache = require("./lib/scoreboard-cache")();

// [SECTION: LIVE STATE]
// Live state: activeDivers (current performer per event) plus
// meetHolds (per-event hold reason). Shared by
// routes/events.js (PUT /:id/status clears them on Completed),
// routes/socket.js (set/get from set_active_diver, meet_hold),
// and any future handler that needs to read live state.
//
// Backed by the `event_live_state` table (migration 034). The
// in-memory maps are a write-through cache rebuilt from the DB
// on boot via init(pool), so a server restart mid-meet doesn't
// wipe the live state.
const liveState = require("./lib/live-state");
const {
  activeDivers,
  meetHolds,
  persistActiveDiver,
  persistMeetHold,
  persistClearMeetHold,
  persistClearAll,
} = liveState;

// Reusable push engine, wires up Web Push (when VAPID is set) plus
// in-app socket banners. Created here so route modules mounted
// further down can inject it as a dependency. The socket attach
// further down picks up the same instance to handle per-user
// rooms + notification:ack.
const push = require("./lib/push")({ pool, io });

// =============================================================
// HELPER: build JWT payload
// [SECTION: TOKEN PAYLOAD]
// =============================================================
async function buildTokenPayload(userId) {
  const u = await pool.query(
    "SELECT id, username, full_name, org_id, is_system_admin, token_version, claims_version, locale FROM users WHERE id = $1",
    [userId],
  );
  if (!u.rows.length) throw new Error("User not found");
  const user = u.rows[0];

  const r = await pool.query(
    "SELECT role FROM user_org_roles WHERE user_id = $1 AND org_id = $2",
    [user.id, user.org_id],
  );
  return {
    id: user.id,
    username: user.username,
    full_name: user.full_name,
    org_id: user.org_id,
    ...(user.org_id === require("./lib/admin-org").INDEPENDENT_ORG_ID ? { independent: true } : {}),
    org_roles: r.rows.map((x) => x.role),
    is_system_admin: user.is_system_admin,
    // Stamped on every issued JWT. verifyToken (lib/middleware.js)
    // rejects any token whose `tv` is older than the current row.
    // Bumping users.token_version invalidates every outstanding
    // session for that user, used by the password change flow,
    // 2FA changes and suspension (Migration 021).
    tv: user.token_version,
    // Migration 106: what role grants, revokes and org moves bump
    // instead. A token whose cv is behind gets rebuilt from here on its
    // next request, so the person keeps their session.
    cv: user.claims_version ?? 0,
    // Migration 052: per-user locale. Null when the user's never set
    // one, so the server falls back to Accept-Language, and the SPA
    // falls back to whatever localStorage remembers. Stamped on the
    // JWT (not just the response body) so resolveLocale in
    // lib/server-i18n.js can find it on every subsequent authed
    // request without a DB round-trip.
    locale: user.locale || null,
  };
}

// =============================================================
// =============================================================
// HEALTH CHECK
// [SECTION: ROUTES: HEALTH]
// =============================================================
// Cheap public-readable health probe used by deploy.sh and any
// external uptime monitor. Confirms two things:
//   * the process is up and serving HTTP
//   * the DB pool can run a trivial query as a sanity check, catches
//     the case where the process bound a port but Postgres is
//     wedged or unreachable, which a port-only liveness check would miss.
//
// 200 + { ok: true, schema_version } when both pass. 503 + { ok:
// false } if the DB query throws, so the deploy script can refuse
// to advance past restart on that signal. No auth needed here,
// monitors and load balancers shouldn't need a credential.
app.get("/api/health", async (_req, res) => {
  try {
    const r = await pool.query(
      "SELECT version FROM public.schema_meta WHERE id = 1",
    );
    res.json({
      ok: true,
      schema_version: r.rows[0]?.version ?? null,
    });
  } catch {
    res.status(503).json({ ok: false });
  }
});

// The monitor's view: health plus the backup, restore-check and deploy
// state the ops scripts leave in OPS_STATE_DIR, and the 5xx count from
// requestWindow above. Public like /api/health, but it reads three files
// on every call, so it gets a limiter. 60 a minute per IP is plenty for
// anything polling it once a minute. See routes/ops-status.js.
function createStatusLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: () => ({ error: serviceText('Too many requests, please try again shortly.') }),
    skip: skipWhenDisabled,
  });
}
app.use(limitRoutes(createStatusLimiter(), require("./routes/ops-status")({ pool, requestWindow, logger })));

// Public deployment settings for the signed-out SPA (the support address
// in the home / login / legal footers). See routes/public-config.js.
app.use(require("./routes/public-config")());

// =============================================================
// METRICS: Prometheus scrape target
// =============================================================
// GET /metrics, see routes/metrics.js. Prometheus scrapes it directly on
// the box. Anything that arrives through the Cloudflare tunnel gets a 404
// unless it carries the METRICS_TOKEN bearer (lib/metrics-access.js),
// because the tunnel forwards every path here and there's no firewall
// in between to lean on.
app.use(require("./routes/metrics")({ pool, metrics, logger }));

// =============================================================
// AUTH ROUTES
// [SECTION: ROUTES: AUTH]
// Login, register, password reset, email verification, 2FA and the
// rest of the account flows live in routes/auth.js.
// =============================================================

app.use(
  require("./routes/auth")({
    pool,
    io,
    push,
    features,
    authLimiter,
    verifyToken,
    optionalAuth,
    buildTokenPayload,
    hashFingerprint,
    sendWelcomeEmail,
    sendVerifyEmailEmail,
    sendNewRoleRequestEmail,
    sendNewOrgRequestEmail,
    sendPasswordChangedEmail,
    sendPasswordResetEmail,
    sendEmailChangeVerify,
    sendEmailChangedNotice,
    sendClaimEmail: email.sendClaimEmail,
    sendNoticeEmail: email.sendNoticeEmail,
    bumpTokenVersion,
    invalidateTokenVersion,
    JWT_SECRET,
    JWT_EXPIRY,
  }),
);

// =============================================================
// ORGANISATION + CLUBS ROUTES
// [SECTION: ROUTES: ORGANISATIONS]
// /api/orgs/* and /api/clubs/* extracted into routes/orgs.js.
// /api/orgs/:id/divers (used by the synchro-partner picker)
// also lives there since it's a per-org listing.
// =============================================================
app.use(require("./routes/orgs")({
  pool,
  push,
  email,
  verifyToken,
  requireSystemAdmin,
  requireMeetEditor,
  requireOrgAdmin,
  isInSameOrg,
  sendOrgDecisionEmail,
}));

// Regions (states / provinces / home nations), migration 088.
app.use(require("./routes/regions")({ pool, verifyToken, isInSameOrg }));

// A club admin's setup: invite link parts, short code, get-started counts.
app.use(require("./routes/club-setup")({ pool, verifyToken }));

// Claims: a federation or state body taking over an account the clubs
// started (migration 089, lib/claims.js).
app.use(require("./routes/claims")({ pool, push, email, verifyToken, requireSystemAdmin, bumpClaimsVersion }));

// =============================================================
// PAYMENTS ROUTES (platform is merchant of record, per Migration 075)
// [SECTION: ROUTES: PAYMENTS]
// Fee config, diver/member/club checkout, refunds, and the payout
// ledger + back-office. Every charge lands on the PLATFORM's own
// Stripe account; who is owed what is tracked in lib/payout-ledger
// and paid out by the operator. `payments` (lib/stripe) is
// constructed once and shared with the webhook handler.
//
// TWO things must be true before a charge can happen: STRIPE_SECRET_KEY
// is set (payments.configured), and the 'payments' feature flag is on
// (payments.enabled). Miss either and every checkout route 503s rather
// than half-working. Setting the secret key WITHOUT STRIPE_WEBHOOK_SECRET
// still refuses to boot, see lib/stripe.
//
// The flag is read fresh on every request, so switching payments on from
// the admin screen takes effect at once, no restart needed.
//
// The webhook is mounted with express.raw (the global JSON parser skips
// /webhooks/stripe above) so Stripe's signature can be verified against
// the untouched body. It stays live whenever Stripe is configured, flag
// or no flag, so money already in flight can still settle.
// =============================================================
app.use(["/api/privacy","/api/admin/privacy"],createSearchLimiter());
app.use(require("./routes/privacy")({
  pool, verifyToken, requireSystemAdmin,
  async onChange(eventId, diverId, { historyOnly = false } = {}) {
    const { emitResult }=require("./lib/result-privacy");
    const { emitVenueState }=require("./lib/venue-state");
    require("./lib/archive-cache").invalidate();
    const events=eventId ? [eventId] : (await pool.query(
      `SELECT DISTINCT c.event_id FROM competitor_dive_lists c JOIN events e ON e.id=c.event_id
       WHERE (c.competitor_id=$1 OR c.partner_id=$1) AND (NOT $2 OR e.status='Completed')`,
      [diverId, historyOnly],
    )).rows.map(r=>r.event_id);
    for (const id of events) {
      scoreboardCache.invalidate(id);
      io.to(`event:${id}`).emit("result_visibility_changed", {event_id:id});
      const state=activeDivers[id];
      if(state && (state.competitor_id===diverId || state.partner_id===diverId)) {
        await emitResult(io,pool,id,"state_update",state);
      }
      if (state) await emitVenueState({io,pool,eventId:id,activePayload:state,onHoldReason:meetHolds[id]?.reason});
    }
  },
}));

app.use(require("./routes/features")({
  features,
  verifyToken,
  requireSystemAdmin,
  logger,
}));

// Replay verification costs more than a read. Keep its per-IP allowance
// separate from every other public endpoint and honour the game switch.
app.use(limitRoutes(createSearchLimiter(), require("./routes/game-scores")({
  verifyToken, requireSystemAdmin,
  pool,
  gate: features.requireFeature("diving_game"),
  postLimit: rateLimit({
    windowMs: 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false,
    skip: skipWhenDisabled,
    message: () => ({ error: serviceText('Too many requests, please try again shortly.') }),
  }),
})));


const payments = require("./lib/stripe")({
  featureEnabled: () => features.enabled("payments"),
});
app.use(require("./routes/payments")({
  pool,
  verifyToken,
  optionalAuth,
  requireOrgRole,
  requireEventManager,
  requireMeetEditor,
  requireClubAdmin,
  requireSystemAdmin,
  logger,
  payments,
  email,
}));
app.post(
  "/webhooks/stripe",
  express.raw({ type: "application/json" }),
  require("./routes/stripe-webhook")({ pool, logger, payments, email }),
);

// =============================================================
// TEAM ROUTES
// [SECTION: ROUTES: TEAMS]
// /api/orgs/:id/teams, /api/teams/*, team_members,
// /api/teams/:id/dive-lists, and the event_teams routes
// (/api/events/:id/teams[/...]) extracted into routes/teams.js.
// =============================================================
app.use(require("./routes/teams")({
  pool,
  requireMeetEditor,
  requireEventManager,
  requireRoleOrEventDelegate,
  requireTotpForPrivilegedRoles,
  bulkWriteLimiter,
  ensureEventOrgGate,
  isInSameOrg,
  loadEventForEntries,
}));

// =============================================================
// COACH ROUTES
// [SECTION: ROUTES: COACH]
// /api/coach/dashboard, /api/coach/divers, /api/orgs/:id/coach-links,
// /api/coach-links/:id extracted into routes/coach.js.
// =============================================================
app.use(require("./routes/coach")({
  pool,
  verifyToken,
  requireOrgAdmin,
  bulkWriteLimiter,
  loadEventForEntries,
  push,
  // A mid-event withdrawal tells the Control Room (roster_changed) and
  // drops the cached scoreboard.
  io,
  scoreboardCache,
}));

// =============================================================
// CLASS ROUTES (club-private training classes)
// [SECTION: ROUTES: CLASSES]
// /api/clubs/:id/classes[/...], /api/coach/classes, /api/me/classes,
// /api/me/available-classes, see routes/classes.js. Club-private:
// requireClubAdminOnly keeps the federation org_admin out.
// =============================================================
app.use(require("./routes/classes")({
  pool,
  verifyToken,
  requireClubAdminOnly,
  logger,
  payments,
  email,
  features,
}));

// =============================================================
// VENUE INTEGRATION ROUTES
// [SECTION: ROUTES: VENUE]
// /api/venue/scoreboard-state/:event_id: one-shot snapshot
// for hardware bridges (Daktronics, Colorado Time Systems, etc).
// Companion to the `venue.scoreboard_state` socket event
// emitted from routes/socket.js. See lib/venue-state.js for
// the canonical payload spec.
//
// Wrapped in searchLimiter (60/min/IP): the endpoint is anonymous
// and each call runs buildScoreboardState's aggregate CTEs over the
// event's scores, so without a cap a single client could saturate
// the read pool. 60/min is comfortably above a bridge's legitimate
// poll cadence (the socket subscribe_venue is the real-time path).
// =============================================================
app.use(limitRoutes(createSearchLimiter(), require("./routes/venue")({ pool })));

// Cross-org diver search + browse + orgs/all live in routes/
// diver-search.js, extracted to keep server.js manageable. See
// AGENTS.md for the modularisation plan.
app.use(limitRoutes(createSearchLimiter(), require("./routes/diver-search")({ pool, verifyToken })));

// =============================================================
// USER & ROLE MANAGEMENT ROUTES
// [SECTION: ROUTES: USERS]
// All seven endpoints + the role-mutation/token-bump plumbing
// extracted into routes/users.js.
// =============================================================
app.use(require("./routes/users")({
  pool,
  verifyToken,
  requireOrgAdmin,
  requireMeetEditor,
  requireMeetOrClubEditor,
  bumpTokenVersion,
  bumpClaimsVersion,
  invalidateTokenVersion,
  sendRoleDecisionEmail,
  // Self-delete + claim endpoints (Migration 053), rate-limited
  // so a hijacked session can't brute-force the password gate.
  bulkWriteLimiter,
  // Org-admin profile edit + account lifecycle (Migration 058).
  sendVerifyEmailEmail,
  sendPasswordResetEmail,
  hashFingerprint,
  JWT_SECRET,
  // Signed-in role requests (POST /api/role-requests).
  sendNewRoleRequestEmail,
  io,
  // Guardian link requests tell their reviewers, and the parent how it went.
  push,
  sendNoticeEmail: email.sendNoticeEmail,
}));

app.use(require("./routes/membership")({ pool, verifyToken, requireTotpForPrivilegedRoles }));

// Club-change requests + cross-org transfers (Migration 057).
app.use(require("./routes/directory-requests")({ pool, verifyToken, requireTotpForPrivilegedRoles, bumpClaimsVersion }));
app.use(require("./routes/club-changes")({ pool, verifyToken, bumpClaimsVersion }));

// Junior profiles (migration 107): under-13 divers that parents, coaches
// and clubs look after, plus the public handover link they take it over
// with at 13. The handover routes sit in the auth limiter's "other" bucket.
app.use(require("./routes/juniors")({
  pool,
  verifyToken,
  authLimiter,
  bulkWriteLimiter,
  requireTotpForPrivilegedRoles,
  push,
  sendNoticeEmail: email.sendNoticeEmail,
  sendJuniorHandoverEmail: email.sendJuniorHandoverEmail,
}));

// =============================================================
// MEET ROUTES
// [SECTION: ROUTES: MEETS]
// /api/orgs/:id/meets, /api/meets/*, /api/events/:id/meet
// extracted into routes/meets.js.
// =============================================================
app.use(require("./routes/meets")({
  pool,
  optionalAuth,
  requireMeetEditor,
  requireEventManager,
  payments,
  requireMeetOrClubEditor,
  isMeetHostAdmin,
  scoreboardCache,
}));

// =============================================================
// SESSION SCHEDULER ROUTES
// [SECTION: ROUTES: SESSIONS]
// /api/meets/:meetId/sessions:       sessions + inlined blocks
// /api/meets/:meetId/schedule.ics:   public iCal feed
// plus conflict detection, manual edits and live re-flow, all in the
// same file. See docs/session-scheduler.md.
// =============================================================
app.use(require("./routes/sessions")({
  pool,
  optionalAuth,
  // For the conflict-dismissal endpoints and the
  // schedule:conflict_dismissed socket emit.
  requireMeetEditor,
  io,
  // Club-hosted meets: a club admin edits their own meet's schedule.
  requireMeetOrClubEditor,
  isMeetHostAdmin,
}));

// =============================================================
// EVENT ROUTES
// [SECTION: ROUTES: EVENTS]
// CRUD + status transitions extracted into routes/events.js.
// loadEventForEntries (used here AND by the team dive-list +
// diver-portal submit handlers) lives in lib/middleware.js so a
// single helper is shared by all three callers.
// =============================================================
app.use(require("./routes/events")({
  pool,
  JWT_SECRET,
  // Shared middleware instance: the router's anonymous-peek
  // endpoints run the token-version / deleted_at / suspended_at
  // revocation checks through the same 30s cache as every other
  // mount (no second cache to go stale independently).
  optionalAuth,
  io,
  verifyToken,
  requireOrgAdmin,
  requireOrgRole,
  requireEventManager,
  sendEventStartedEmails,
  sendEventResultsEmails,
  activeDivers,
  meetHolds,
  persistClearAll,
  // Push helper used by the international-invite flow to notify
  // an invited federation's admins. Optional: if push isn't
  // wired, the events router just falls back to a silent insert.
  push,
  payments,
  isMeetHostAdmin,
  isEventDelegate,
  requireRoleOrEventDelegate,
  requireTotpForPrivilegedRoles,
  // Who may record a dive-off's scores (the host-org score rule).
  scoreAuthority,
}));

// =============================================================
// EVENT STAFF (managers + judges + per-judge views)
// [SECTION: ROUTES: EVENT STAFF]
// /api/events/:id/managers (CRUD), /api/events/:id/judges (panel
// CRUD), /api/events/:eventId/my-judge-number, /api/events/:eventId/
// dive-scores, /api/judge/my-events extracted into routes/event-staff.js.
// =============================================================
app.use(require("./routes/event-staff")({
  pool,
  requireOrgRole,
  requireMeetEditor,
  requireEventManager,
  ensureEventOrgGate,
  isInSameOrg,
  requireRoleOrEventDelegate,
}));

// =============================================================
// CONTROL ROOM ROUTES
// [SECTION: ROUTES: CONTROL ROOM]
// 10 endpoints (roster + reorder + randomise + check-in +
// late-entry + CSV import + public history) extracted into
// routes/control-room.js along with the local parseCsv helper.
// =============================================================
app.use(require("./routes/control-room")({
  pool,
  requireOrgRole,
  requireMeetEditor,
  bulkWriteLimiter,
  ensureEventOrgGate,
  // Cut 2 referee sign-off needs the push engine for the request
  // path + bcrypt/totp for the credential-fallback verification
  // path.
  push,
  bcrypt,
  totp: require("./lib/totp"),
  // Shared pre-meet gate (stashes req.event, same 409 contract
  // everywhere), keeps the dive-order routes on the exact same
  // message/shape as the rest of the app.
  ensureEventPreMeet,
  // Club-hosted meets: event delegates get past the operator gates.
  requireRoleOrEventDelegate,
  requireTotpForPrivilegedRoles,
  // The history read is public once an event is Live; before that it
  // needs to know who's asking.
  optionalAuth,
}));

// =============================================================
// SCOREBOARD (public)
// [SECTION: ROUTES: SCOREBOARD]
// /api/scoreboard/:eventId and /leaderboard, see routes/scoreboard.js
// and lib/scoreboard-cache.js.
// =============================================================

app.use(require("./routes/scoreboard")({
  pool,
  scoreboardCache,
  metrics,
  optionalAuth,
}));

// =============================================================
// SCORE CORRECTION + AUDIT LOG
// [SECTION: ROUTES: SCORE CORRECTION]
// PUT /api/scores/:id (the host's meet manager amends a score) and
// GET /api/events/:id/score-audit (audit trail) extracted into
// routes/score-correction.js. The HTTP correction handler also
// invalidates scoreboardCache and broadcasts a `score_corrected`
// socket event to the event's room, which needs both io and the
// cache as factory deps.
// =============================================================
// Built here rather than down in [SECTION: RECORDS]: every path that
// writes a score needs it, and this is the first of them. Score
// correction, conflict resolution, manual entry and the socket all
// hand a changed dive to recomputeRecordKeys (a new one to
// checkAndApplyRecords).
const { checkAndApplyRecords, recomputeRecordKeys, router: recordsRouter } =
  require("./lib/records")({ pool, readPool, optionalAuth });

app.use(require("./routes/score-correction")({
  pool,
  io,
  scoreboardCache,
  verifyToken,
  requireEventManager,
  // Who may change a score by hand: the host's meet managers only.
  scoreAuthority,
  recomputeRecordKeys,
}));

// =============================================================
// DASHBOARD BUNDLE
// [SECTION: ROUTES: DASHBOARD]
// /api/dashboard returns every role-scoped slice the dashboard
// view needs in one round trip: events, role requests,
// pending orgs, recent activity, judge events, coach divers.
// Replaces the previous fan-out of 5–6 separate API calls on
// dashboard mount.
// =============================================================
app.use(require("./routes/dashboard")({
  pool,
  verifyToken,
}));

// =============================================================
// FEDERATION-WIDE AUDIT
// [SECTION: ROUTES: AUDIT]
// /api/audit/scores + /api/audit/roles + /api/audit/recent:
// cross-event / cross-user audit views for org admins doing
// dispute investigations and compliance review. The per-event
// /api/events/:id/score-audit (inside score-correction.js) and
// per-user /api/users/:id/role-audit (inside users.js) remain
// for drill-down navigation.
// =============================================================
app.use(require("./routes/audit")({
  pool,
  requireOrgAdmin,
}));

// =============================================================
// DIVE LIST TEMPLATES
// [SECTION: ROUTES: DIVE TEMPLATES]
// Per-diver saved combinations (CompetitorView load/save)
// extracted into routes/templates.js.
// =============================================================
app.use(require("./routes/templates")({ pool, verifyToken }));
// Meet Manager's saved event templates. Each belongs to one org, club or
// region and only its own admins use it; the router works out which scope
// a request is in and checks the seat itself (see the file header).
app.use(require("./routes/event-templates")({ pool, verifyToken, requireTotpForPrivilegedRoles }));

// =============================================================
// CONFLICT RESOLUTION
// =============================================================
// Companion endpoints to the conflict_pending socket event
// (routes/socket.js submit_score): list a judge's pending
// conflicts and resolve one, with the score write and audit log.
// See routes/conflicts.js and docs/offline-p1-design.md §4.
// =============================================================
app.use(require("./routes/conflicts")({
  pool, io, scoreboardCache, verifyToken, scoreAuthority, recomputeRecordKeys,
}));

// =============================================================
// LATE-ARRIVAL REVIEW (P4)
// =============================================================
// Operator's tray for rows the deadline-with-review gate flagged
// (see lib/deadline-gate.js + DEC-04 in offline-inventory.md).
// Lists pending late-arrival rows + accepts approve/deny.
// =============================================================
app.use(require("./routes/late-arrivals")({ pool, requireOrgRole, requireRoleOrEventDelegate }));

// =============================================================
// MANUAL SCORE ENTRY (P5)
// =============================================================
// POST /api/scores/manual-entry: operator types each judge's
// score during a fallback episode (extended outage; judges
// showing values on phone screens). See docs/offline-p1-design.md
// §Phase 5.
// =============================================================
// The record check comes from lib/records, built up by the score
// correction section: manual entry completes dives too.
app.use(require("./routes/manual-scores")({
  pool, io, scoreboardCache, verifyToken, scoreAuthority,
  checkAndApplyRecords, recomputeRecordKeys,
}));

// =============================================================
// COMPETITOR ROUTES
// [SECTION: ROUTES: COMPETITOR]
// /api/competitor/submit-list extracted into routes/competitor.js.
// =============================================================
app.use(require("./routes/competitor")({
  pool,
  verifyToken,
  requireOrgRole,
  bulkWriteLimiter,
  loadEventForEntries,
  push,
}));

// =============================================================
// DIVE DIRECTORY
// [SECTION: ROUTES: DIVE DIRECTORY]
// /api/dive-directory extracted into routes/dive-directory.js.
// =============================================================
app.use(require("./routes/dive-directory")({ pool, verifyToken, requireOrgRole }));

// =============================================================
// DIVER PROFILE & HISTORY
// [SECTION: ROUTES: DIVER PROFILE]
// /api/divers/:id/profile, /analytics, and /api/users/me/dashboard
// extracted into routes/diver-profile.js along with the local
// canViewDiverProfile / canViewDiverPrivate helpers and the
// KNOWN_WIDGETS whitelist.
//
// Wrapped in searchLimiter (60/min/IP) to match its sibling
// judge-analytics: the /analytics endpoint is anonymous-readable
// and fans out ~12 multi-join aggregate CTEs per request, so an
// unauth client could otherwise saturate the read pool.
// =============================================================
app.use(limitRoutes(createSearchLimiter(), require("./routes/diver-profile")({
  pool,
  readPool,
  verifyToken,
  optionalAuth,
  parseDateRange,
})));

// =============================================================
// JUDGE ANALYSIS
// [SECTION: ROUTES: JUDGE ANALYTICS]
// /api/judges/:id/profile, /api/judges/:id/analytics, and
// /api/users/me/judge-dashboard. The analytics endpoint computes
// per-judge metrics referenced against the World Aquatics-trim
// kept mean for each dive (PART FOUR Article 9.1.5 trim rules), the
// same "kept set" the dive-points formula uses, so a judge's
// deviation from it is the same signal an WA judges' assessor
// would compute by hand. See routes/judge-analytics.js for the
// permission model (judge sees own; org admins / managers /
// referees see same-org judges; sysadmin sees all).
// =============================================================
// AUDIT FIX (Medium-2): wrap the public judge-analytics router in
// searchLimiter. The /api/judges/:id/analytics endpoint still
// scans scores ⨝ events ⨝ event_judges ⨝ competitor_dive_lists ⨝
// dive_directory per request, once in the bundled statement and once
// in each of the three date-bearing widgets (see
// JUDGE_ANALYTICS_BUNDLE). The directory endpoint runs ILIKE + a
// LATERAL COUNT(*) over all scores. Both are public; without a limiter an
// unauth client can saturate the read pool. searchLimiter (60/min/
// IP) is well above any legitimate typeahead use of the directory.
app.use(limitRoutes(createSearchLimiter(), require("./routes/judge-analytics")({
  pool,
  readPool,
  verifyToken,
  optionalAuth,
  parseDateRange,
})));

// =============================================================
// RECORDS
// [SECTION: RECORDS]
// Moved into lib/records.js (Phase 2 of the server.js split).
// The factory (built above the manual-scores mount) exposes both
// checkAndApplyRecords (run whenever a dive completes, from the
// socket submit_score handler and from manual entry) and a tiny
// Express router with the public GET /api/records endpoint (the
// /records page), mounted here.
//
// It used to sit behind verifyToken. Now that anyone can read it,
// it gets the same 60/min/IP throttle as the other public reads
// (profiles, judge analytics, the archives); a person paging
// through books makes a request per book, nowhere near that.
// =============================================================
app.use(limitRoutes(createSearchLimiter(), recordsRouter));

// =============================================================
// SOCKET ENGINE
// [SECTION: SOCKET ENGINE]
// Every io.use / socket.on handler lives in routes/socket.js.
// We hand it the dependencies it needs: pool, JWT_SECRET, the
// auth helpers, isValidScore, the records helper, the shared
// activeDivers / meetHolds maps from lib/live-state, and the push
// engine (the connection handler joins per-user rooms + accepts
// notification:ack messages).
// =============================================================
require("./routes/socket")({
  io,
  pool,
  JWT_SECRET,
  socketRequireRole,
  socketCanManageEvent,
  socketMaintenanceBlocked,
  isValidScore,
  isTokenVersionCurrent,
  sessionClaimsForSocket,
  refreshSocketSession,
  checkAndApplyRecords,
  recomputeRecordKeys,
  activeDivers,
  meetHolds,
  persistActiveDiver,
  persistMeetHold,
  persistClearMeetHold,
  scoreboardCache,
  metrics,
  push,
  trustProxy: app.get("trust proxy fn"),
});

// =============================================================
// WEB PUSH ROUTES
// [SECTION: ROUTES: WEB PUSH]
// /api/push/* + /api/notifications/* live in routes/push.js. The
// engine itself (lib/push.js) is shared with the socket layer +
// any feature that wants to fire a notification (referee sign-off,
// judge calls, "you're up next", ...).
// =============================================================
app.use(require("./routes/push")({ verifyToken, push }));

// Periodic expirer, cheap thanks to the partial index on
// (status, expires_at). Five-minute cadence is plenty: a
// stale-by-30-seconds row in the inbox isn't worth a tighter
// loop, and the engine refuses to re-dispatch expired rows
// regardless of when this fires.
setInterval(() => {
  push.expireOld().catch((err) =>
    console.error("[push expire]", err.message),
  );
}, 5 * 60 * 1000).unref();

// =============================================================
// RESULTS ARCHIVE
// [SECTION: ROUTES: ARCHIVE]
// /api/archive, /api/archive/clubs, /api/archive/:eventId/results
// extracted into routes/archive.js.
// =============================================================
// The recap (/api/archive/:eventId/results) is uncached but spectators
// open it straight from the scoreboard, so it gets more room than a PDF.
app.use(limitRoutes(createExportLimiter({ limit: 120 }), require("./routes/archive")({ pool, readPool }), {
  overrides: {
    "/api/archive": createListingLimiter(),
    "/api/archive/clubs": createListingLimiter(),
  },
}));

// DiveRecorder mined archive (dr_* tables): public, read-only
// browse of historical results imported from diverecorder.co.uk.
// Anonymous-readable like the live archive; throttled with the same
// public-read limiter.
app.use(limitRoutes(createSearchLimiter(), require("./routes/dr-archive")({ pool, readPool, requireSystemAdmin })));

// Optional scheduled DiveRecorder incremental sync. Off by default;
// set DR_IMPORT_SYNC_HOURS=24 (or any positive number, a month is fine)
// to pull newly published meets on that cadence. onlyNew mode keeps each
// run cheap. Uses the same single-flight runner as the sysadmin "import
// now" button, so a manual run and the schedule never overlap.
// repeatEvery rather than setInterval, which turns anything over ~596
// hours into a 1 ms loop.
{
  const syncHours = Number(process.env.DR_IMPORT_SYNC_HOURS || 0);
  if (syncHours > 0) {
    const { startImport, repeatEvery } = require("./lib/diverecorder-import-runner");
    logger.info({ syncHours }, "DiveRecorder scheduled sync enabled");
    repeatEvery(syncHours * 60 * 60 * 1000, () => {
      startImport(pool, { onlyNew: true, trigger: "schedule" });
    });
  }
}

// =============================================================
// PDF + CSV EXPORT
// [SECTION: ROUTES: PDF EXPORT]
// 4 PDFs (program, start-list, score-sheet, results) + 1 CSV
// (per-dive results) extracted into routes/pdf.js along with
// the local csvCell / csvRow helpers and the World Aquatics trim
// annotation used by the score sheet.
// =============================================================
app.use(limitRoutes(createExportLimiter(), require("./routes/pdf")({ pool, optionalAuth })));

// =============================================================
// JUDGE RANKING ANALYSIS
// [SECTION: ROUTES: JUDGE RANKING]
// "What would the standings have been if every judge had scored
// unanimously like one specific judge?" Powers the in-page table
// + score-chip tooltip enhancement on Completed events, plus CSV
// + PDF exports for federation reporting. See routes/judge-
// ranking.js for the rationale (public read; v1 individual only).
// =============================================================
app.use(limitRoutes(createExportLimiter(), require("./routes/judge-ranking")({ pool, optionalAuth })));

// =============================================================
// PUBLIC DIVER PROFILE
// [SECTION: ROUTES: PUBLIC PROFILE]
// /api/public/divers/:public_slug (JSON) and /diver/:public_slug
// (server-rendered OG-tagged HTML for social-network crawlers,
// SPA fall-through for browsers). Mounted BEFORE the SPA static
// fallback so the crawler path can next() into it.
// =============================================================
app.use(limitRoutes(createExportLimiter(), require("./routes/public-profile")({ pool, readPool })));

// =============================================================
// SPA FALLBACK (must come after all API routes)
// [SECTION: SPA FALLBACK]
//
// Hard-refreshing /dashboard (or any client-side route) hits
// Express, not the Vue router. We send index.html so the SPA
// can boot and take over the route client-side. /api and
// /socket.io paths fall through so unknown API requests get a
// proper 404 below instead of an HTML page.
//
// (Express 5 dropped support for `app.get('*', ...)` in
// path-to-regexp v8, so we use middleware here.)
// =============================================================

app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  if (req.path.startsWith('/api/')) return next();
  if (req.path.startsWith('/socket.io/')) return next();
  // A hashed chunk that isn't on disk is from an older build (every deploy
  // rebuilds dist/ in place). Answering it with the shell gave the browser
  // a 200 of HTML for a .js URL, which the service worker then cached
  // for good. A plain 404 lets the import fail cleanly so the SPA can
  // reload itself onto the new build.
  if (req.path.startsWith('/assets/')) return next();
  sendSpaShell(req, res, next);
});

// Final 404 for unmatched /api/* and non-GET requests, so they
// don't quietly succeed with HTML or a Vite dev page.
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: serviceText('Not found') });
  }
  res.status(404).type('text/plain').send(serviceText('Not found'));
});

// Last stop for anything passed to next(err): the JSON body parser's 400
// (malformed JSON) and 413 (over the 256kb limit), a failed read of the
// SPA shell, an async route handler that rejected (Express 5 forwards
// those). Without this they fell through to Express's own handler, which
// answers with an HTML error page (not the { error } the SPA and API
// clients read) and prints a full stack trace for every junk request.
// A client's mistake is one warn line; a real failure is logged in full.
const { t: serverT } = require("./lib/server-i18n");
app.use((err, req, res, next) => {
  const raw = Number(err.status || err.statusCode);
  const status = raw >= 400 && raw < 600 ? raw : 500;
  if (status >= 500) {
    logger.error({ err, method: req.method, path: req.path }, "request failed");
  } else {
    logger.warn({ status, method: req.method, path: req.path, reason: err.type || err.message }, "request refused");
  }
  // Headers already out: all Express can do is drop the connection, and
  // its default handler knows how.
  if (res.headersSent) return next(err);
  const code = err.type === "entity.parse.failed" ? "bad_json"
    : err.type === "entity.too.large" ? "body_too_large"
    : undefined;
  const message = status >= 500 ? serverT(req, "errors.server_error")
    : status === 404 ? serverT(req, "errors.not_found")
    : serverT(req, "errors.validation_failed");
  if (req.path.startsWith("/api/") || req.path.startsWith("/webhooks/")) {
    return res.status(status).json({ error: message, ...(code ? { code } : {}) });
  }
  res.status(status).type("text").send(message);
});

// =============================================================
// START
// =============================================================

// Boot runs in two halves around listen().
//
// bootChecks() is awaited BEFORE the port opens: the feature flags
// (fatal if unreadable), the default-admin refusal (fatal), and the
// live-state rehydrate. It used to run inside the listen callback,
// unawaited, so the first requests after a restart were served with
// every flag reading off (maintenance and signups included) and a
// Control Room socket that reconnected in that window got no active
// diver. Worse, a set_active_diver landing then was overwritten by the
// pre-restart row when init() caught up.
//
// startBackgroundJobs() runs once we're listening: the sweepers, the
// schema-version log line and the audit snapshot + purge, none of which
// a request depends on.
async function bootChecks() {
  // Pull the feature flags into memory before we take a single request.
  // This is NOT best-effort. Serving with a guessed flag state is how you
  // end up charging cards on a launch day you meant to keep quiet, so a
  // read failure here kills the boot. The table arrives in migration 085;
  // an old database that predates it is a migration problem, not something
  // to paper over at runtime.
  try {
    await features.load();
  } catch (err) {
    logger.fatal(
      { err: err.message },
      "could not read feature_flags — run `npm run migrate`. Refusing to serve.",
    );
    process.exit(1);
  }
  if (payments.configured && !features.enabled("payments")) {
    logger.warn("Stripe is configured but the 'payments' feature flag is OFF. Checkout routes will 503; the webhook stays live so in-flight payments still settle.");
  }
  if (!payments.configured) {
    logger.warn("Payments dormant: STRIPE_SECRET_KEY unset. Checkout routes will return 503.");
  }

  // Heads up: refuse to serve a production deployment whose
  // bootstrap system_admin still answers to the well-known init.sql
  // credentials (admin / admin). Anyone who can reach the login
  // page owns the platform until that password is rotated. One
  // bcrypt.compare against the stored hash at boot; NOT best-
  // effort: a match is a fatal log + exit. Dev / test installs
  // (NODE_ENV unset) and the intentional fixtures in
  // seed_test_data.sql are unaffected. A query error (e.g. half-
  // migrated DB) only warns, the other boot checks below stay
  // best-effort and fail-open on infrastructure trouble.
  if (process.env.NODE_ENV === "production") {
    try {
      const r = await pool.query(
        "SELECT password FROM users WHERE username = 'admin' AND is_system_admin = TRUE",
      );
      const hash = r.rows[0]?.password;
      if (hash && (await bcrypt.compare("admin", hash))) {
        logger.fatal(
          "the bootstrap system_admin 'admin' still has the default password from init.sql — sign in, rotate it via the User Manager, then redeploy. Refusing to serve.",
        );
        process.exit(1);
      }
    } catch (err) {
      logger.warn({ err: err.message }, "default-admin-password boot check failed; continuing");
    }
  }

  // Rehydrate live-state cache from event_live_state. Best-
  // effort: if the table doesn't exist yet (DB pre-dates
  // migration 034) the helper logs and returns. After
  // rehydrate the in-memory maps reflect any meet that was
  // running when the previous server instance shut down.
  try {
    await liveState.init(pool);
  } catch (err) {
    logger.warn({ err: err.message }, "live-state rehydrate failed");
  }
}

function startBackgroundJobs() {
  require("./lib/member-retention").startRetention(pool,logger);

  // Start the idempotency-keys TTL sweeper (migration 054).
  // Background interval inside this Node process; deletes rows
  // older than 72 hours every hour. Safe to call before any
  // route uses idempotency: if the table doesn't exist yet
  // the first sweep logs an error and the next deploy applies
  // the migration. FYI, see docs/offline-p1-design.md §2 for
  // the retention rationale.
  try {
    require("./lib/idempotency-sweeper").start({ pool });
  } catch (err) {
    logger.warn({ err: err.message }, "idempotency-sweeper start failed");
  }

  // Claims sweep (migration 089): hourly, resolves votes whose window has
  // closed and withdraws claims nobody verified. Not payments-gated.
  try {
    require("./lib/claims").start({ pool, push, email, bumpClaimsVersion, logger });
  } catch (err) {
    logger.warn({ err: err.message }, "claims sweeper start failed");
  }

  // Start the auto-withdraw sweeper (migrations 076/078): hourly, books a
  // withdrawal for every org/club that enabled it once their balance
  // clears the threshold.
  //
  // Started on `configured`, not `enabled`. The payments flag can be flipped
  // on from the admin screen hours after boot, and a sweeper that latched
  // onto the flag at startup would sit there doing nothing until someone
  // remembered to restart. Each sweep re-checks the flag instead, so while
  // payments are off it's an hourly no-op costing one branch.
  if (payments.configured) {
    try {
      require("./lib/auto-withdraw").start({ pool, payments, logger, email });
    } catch (err) {
      logger.warn({ err: err.message }, "auto-withdraw sweeper start failed");
    }
  }
  pool.query("SELECT version, applied_at FROM schema_meta WHERE id = 1")
    .then((v) => {
      if (v.rows[0]) {
        logger.info(
          { schema_version: v.rows[0].version, applied_at: v.rows[0].applied_at },
          "schema_meta loaded",
        );
      } else {
        logger.warn("schema_meta has no rows — run migration 008");
      }
    })
    .catch((err) => logger.warn({ err: err.message }, "couldn't read schema_meta"));
  // Audit retention: snapshot the audit tables to AUDIT_SNAPSHOT_DIR (when
  // set) and then purge rows past 30 days. Now and daily after that, see
  // lib/audit-snapshot.js.
  try {
    require("./lib/audit-snapshot")({ pool, logger }).start();
  } catch (err) {
    logger.warn({ err: err.message }, "audit retention job start failed");
  }
}

// [SECTION: START]
const PORT = process.env.PORT || 3000;

// Only bind the port when this file is the entry point (i.e. node
// server.js or pm2 start server.js). When server.js is required by
// the integration test runner we skip listen() and instead export
// the app + server so the test can drive it without a side-effect
// listener that the process never closes.
if (require.main === module) {
  // Belt and braces for async code nobody awaits. socket.io ignores the
  // promise an async handler returns, so a throw outside a handler's own
  // try lands here, and Node's default for an unhandled rejection is to
  // exit: one bad packet (or one DB blip) and every live meet on the box
  // loses its sockets. Log it and keep serving. uncaughtException still
  // exits, that's a genuinely broken process.
  process.on("unhandledRejection", (reason) => {
    logger.error(
      { err: reason instanceof Error ? reason : { message: String(reason) } },
      "unhandled promise rejection, still serving",
    );
  });

  // Nothing listens until the flags and live state are in memory, see
  // bootChecks(). A fatal check exits from inside it.
  bootChecks().then(() => {
    // A SIGTERM that landed mid-boot is already tearing things down.
    if (shuttingDown) return;
    server.listen(PORT, () => {
      logger.info({ port: PORT }, "diving app started");
      startBackgroundJobs();
    });
  });

  // -------- Graceful shutdown --------
  // SIGTERM (deploy script / Docker / pm2 restart) and SIGINT
  // (Ctrl-C in dev) drop us here. Without trapping these, Node
  // exits the process while in-flight HTTP requests are still
  // running, sockets get yanked without a `disconnect` event,
  // and the pg pool's open connections become Postgres zombies
  // for a few seconds. With this handler:
  //
  //   1. io.close() disconnects every socket.io client and then
  //      closes the HTTP server it's attached to, which stops new
  //      connections and waits for requests already in flight.
  //   2. Drain the pg pools (pool.end waits for queries in flight).
  //   3. Exit 0.
  //
  // The order matters. This used to await server.close() first, but an
  // upgraded WebSocket (or a pending long-poll) keeps the HTTP server
  // open, and during a meet there's always a spectator connected. The
  // close never finished, the pools were never drained, and the process
  // sat there until the deadline.
  //
  // The deadline sits under ecosystem.config.js's kill_timeout (5s): past
  // that PM2 SIGKILLs anyway, and it's better we exit on our own terms.
  const SHUTDOWN_DEADLINE_MS = 4_500;
  let shuttingDown = false;
  async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "graceful shutdown beginning");

    const deadline = setTimeout(() => {
      logger.error("graceful shutdown deadline hit — forcing exit");
      process.exit(1);
    }, SHUTDOWN_DEADLINE_MS);
    deadline.unref();

    try {
      // Also fine if a signal lands during boot, before listen(): the
      // server-not-running error is just logged.
      await new Promise((resolve) => io.close((err) => {
        if (err) logger.warn({ err: err.message }, "http server close reported an error; continuing");
        resolve();
      }));
      logger.info("socket.io and http server closed");
      // Drain the pg pools. New queries on them reject immediately after
      // end() is called. readPool is the same object as pool unless a
      // replica is configured.
      for (const p of readPool === pool ? [pool] : [pool, readPool]) {
        try {
          await p.end();
        } catch (err) {
          logger.warn({ err: err.message }, "pool.end threw; continuing");
        }
      }
      logger.info("pg pool drained");
      logger.info("graceful shutdown complete");
      clearTimeout(deadline);
      process.exit(0);
    } catch (err) {
      logger.error({ err: err.message }, "graceful shutdown failed");
      clearTimeout(deadline);
      process.exit(1);
    }
  }
  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.on("SIGINT",  () => gracefulShutdown("SIGINT"));
}

module.exports = { app, server, pool, io, features };
