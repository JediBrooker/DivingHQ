const { emitResult, officialSockets, spectatorPacket } = require("../lib/result-privacy");
const { resolveLocale } = require("../lib/server-i18n");
const { serviceText, withLanguage } = require('../lib/service-copy.js');
// Socket engine: every io.on / socket.on handler the app uses.
// Extracted from server.js as part of the Phase-3 split. Factory
// signature mirrors the rest of the route modules: pass in the
// pieces it needs and the function attaches handlers to `io`.
//
// Wires up:
//   * io.use(handshake)          : soft JWT verify, stash userId,
//                                   org_id, roles, sysadmin flag,
//                                   honour token_version (Migration 021)
//   * connection                 : replay the live diver of events
//                                   this user judges or drives, join
//                                   user/org rooms, register events
//   * subscribe_event            : explicit room join
//   * set_active_diver           : driven by Control Room
//   * get_active_diver           : on-demand pull for late joiners, and
//                                   with an ack the live dive's scores
//   * submit_score               : judge scoring (transactional)
//   * announce_score             : Control Room "say it on screen"
//   * referee_failed_dive / cap_scores / redive
//   * meet_hold / meet_resume / get_meet_hold
//
// All event-scoped emits use io.to(`event:${id}`) so two
// concurrent meets on the same instance don't cross-leak score
// events to each other's spectators.
//
// Per-event authz comes from socketCanManageEvent, which verifies the
// event belongs to the caller's org or that they have an
// event_managers row. Rate limiting is per-(action, user) so a
// single role-holder can't spam meet_hold cycles.

const { verifySocketTicket, nativeSocketLifetimeMs } = require("../lib/socket-ticket");
const jwt = require("jsonwebtoken");
const { eventControl: defaultEventControl, LEASE_MS } = require("../lib/event-control");
const createIdempotency = require("../lib/idempotency");
const { readSessionCookie } = require("../lib/session-cookie");
const { trustProxyHops } = require("../lib/trust-proxy");
const { announceRecords } = require("../lib/records");
const { insertScoreAudit, isValidScore, rescoreReason } = require("../lib/score-audit");
const { isUuid } = require("../lib/uuid");
const { isSessionClaims } = require("../lib/middleware");
const { canSeeEvent } = require("../lib/event-visibility");
const { storedDiveScores } = require("../lib/dive-scores");
// Held as the module object and called through it, never destructured:
// test/socket-rate-limit.test.js swaps emitVenueState on this cached
// module to keep the DB out of the unit tests.
const venueState = require("../lib/venue-state");

// Sliding-window counter, one timestamp list per key. limited() records
// the attempt and says whether the key was already at its limit; a
// refused attempt isn't recorded, so hammering past the cap doesn't push
// the window out. prune() drops lists that have gone quiet, the maps
// would otherwise keep a key for every judge/user/IP ever seen.
function makeWindowLimiter() {
  const windows = new Map();   // key -> [t, ...]
  return {
    limited(key, { limit, windowMs }) {
      const now = Date.now();
      const arr = (windows.get(key) || []).filter((t) => t > now - windowMs);
      windows.set(key, arr);
      if (arr.length >= limit) return true;
      arr.push(now);
      return false;
    },
    prune(windowMs) {
      const cutoff = Date.now() - windowMs;
      for (const [key, arr] of windows) {
        const fresh = arr.filter((t) => t > cutoff);
        if (fresh.length === 0) windows.delete(key);
        else windows.set(key, fresh);
      }
    },
  };
}

module.exports = function attachSocket({
  io,
  pool,
  JWT_SECRET,
  // From lib/middleware. socketRequireRole (no roles) is the auth +
  // maintenance gate every write below passes first; the role checks
  // proper are socketCanManageEvent for the Control Room events and
  // submit_score's own panel check. socketMaintenanceBlocked is the bare
  // maintenance check, for notification:ack, which needs no role.
  socketRequireRole,
  socketCanManageEvent,
  socketMaintenanceBlocked = () => false,
  // isValidScore is still handed in by server.js and ignored: the rule
  // comes from lib/score-audit (required above), the one the HTTP
  // routes use, so the two paths can't disagree.
  isTokenVersionCurrent,
  // Also lib/middleware: the same checks, but they rebuild a socket's
  // roles after a role change (claims_version) instead of treating it as
  // revoked. Optional, the unit tests only hand over isTokenVersionCurrent.
  sessionClaimsForSocket,
  refreshSocketSession,
  // From lib/records:
  checkAndApplyRecords,
  recomputeRecordKeys,
  // From lib/live-state:
  activeDivers,
  meetHolds,
  eventControl = defaultEventControl,
  // Persistence helpers: fire-and-forget DB writes that mirror
  // the in-memory map mutations so a server restart mid-meet
  // doesn't leak the live state.
  persistActiveDiver,
  persistMeetHold,
  persistClearMeetHold,
  // From lib/scoreboard-cache: optional, invalidated whenever a
  // score commits or a referee action lands so the next
  // /api/scoreboard read rebuilds. Pass null in tests where the
  // cache isn't relevant; the calls below tolerate it.
  scoreboardCache,
  // Optional metrics object (lib/metrics). When supplied we
  // increment the connection gauge + score counters; when null
  // (tests) the calls are no-ops.
  metrics,
  // From server.js: app.get("trust proxy fn"), so clientIp resolves
  // the same address req.ip does. Optional; see clientIp.
  trustProxy,
  // From lib/push: optional. When supplied the connection
  // handler joins per-user rooms (`user:<id>`) so the engine can
  // io.to()` an in-app banner, and adopts a `notification:ack`
  // listener so the SPA's banner click marks the row read.
  push,
}) {
  if (!io || !pool || !JWT_SECRET) {
    throw new Error("attachSocket requires { io, pool, JWT_SECRET, … }");
  }
  // Idempotency layer (migration 054 + lib/idempotency.js).
  // Socket handlers that accept writes call `idem.socketCheck`
  // on the incoming payload's `idempotency_key` and replay the
  // cached response on hit. See docs/offline-p1-design.md §2.
  const idem = createIdempotency({ pool });

  const claimsForSocket = sessionClaimsForSocket
    || (async (decoded) => ((await isTokenVersionCurrent(decoded.id, decoded.tv)) ? decoded : null));
  // Every signed-in socket goes through this before it does anything.
  // false means revoked: disconnect it.
  const socketSessionOk = refreshSocketSession
    || ((socket) => isTokenVersionCurrent(socket.userId, socket.userTokenVersion));

  // -----------------------------------------------------------
  // Handshake: soft JWT verify
  // -----------------------------------------------------------
  // We don't reject (spectators connect with no token), but if a
  // valid token is present we stash the user id on the socket so
  // privileged events can be attributed to a verified user.
  io.use(async (socket, next) => {
    // Auth source, in order:
    //   * auth.token === 'spectator' → explicit anonymous opt-out
    //     (a logged-in user viewing a public board), ignore the cookie.
    //   * auth.token === <jwt>       → API clients + the e2e harness.
    //   * else                       → the SPA's httpOnly session cookie,
    //                                   which rides the handshake headers
    //                                   (browser JS can't read it to pass
    //                                   it via auth.token anymore).
    // Everything below runs inside the try. socket.io never looks at
    // what this async middleware returns, so a throw that escaped it
    // (a malformed cookie, a DB error in the tv check) was an unhandled
    // rejection, and that takes the process down. Any failure here just
    // means the connection carries on as an anonymous spectator.
    try {
      const authToken = socket.handshake.auth?.token;
      const ticket = socket.handshake.auth?.ticket;
      const nativeTicket = ticket != null && authToken !== "spectator";
      const raw = authToken === "spectator"
        ? null
        : (authToken || readSessionCookie(socket.handshake.headers?.cookie));
      if (raw || nativeTicket) {
        const decoded = nativeTicket
          ? verifySocketTicket(ticket, JWT_SECRET)
          : jwt.verify(raw, JWT_SECRET, { algorithms: ["HS256"] });
        // Sessions only, verifyToken's own test: the 2FA step-up,
        // password-reset and email-verify tokens share the secret but
        // carry `type` and no `id`.
        // Validate tv via the same 30s cache the HTTP path uses.
        // A revoked session must lose its socket privileges too.
        // Roles changed since the token was minted get rebuilt here.
        const claims = (nativeTicket || isSessionClaims(decoded)) ? await claimsForSocket(decoded) : null;
        if (nativeTicket && !claims) return next(new Error(serviceText('Session revoked')));
        if (claims) {
          socket.userId = claims.id;
          socket.userLocale = claims.locale || null;
          socket.userOrgId = claims.org_id;
          socket.userIsSystemAdmin = !!claims.is_system_admin;
          socket.userOrgRoles = claims.org_roles || [];
          socket.userClaimsVersion = claims.cv ?? 0;
          // Stash the token version so socketCanManageEvent can
          // re-check it on every privileged action (catches role
          // revocation / 2FA-bump on a long-lived websocket).
          socket.userTokenVersion = decoded.tv != null ? Number(decoded.tv) : null;
          if (nativeTicket) socket.nativeSessionExpires = decoded.session_exp;
        }
      }
    } catch {
      if (socket.handshake.auth?.ticket != null && socket.handshake.auth?.token !== "spectator") {
        return next(new Error(serviceText('Invalid socket ticket')));
      }
      // Invalid token (or a DB wobble on the tv check), treat as
      // anonymous (spectator).
    }
    next();
  });

  // -----------------------------------------------------------
  // XFF / IP: the same answer Express gives for req.ip, so audit-log
  // IPs and the per-IP limits can't be forged from the header.
  // -----------------------------------------------------------
  // server.js hands in app.get("trust proxy fn"), the exact predicate
  // Express compiled from TRUST_PROXY. Without it (unit tests) we count
  // hops the way lib/trust-proxy reads the variable, so the two can't
  // disagree about what "true" means.
  const isTrustedProxy = typeof trustProxy === "function"
    ? trustProxy
    : (() => {
        const hops = trustProxyHops();
        return (_addr, i) => i < hops;
      })();

  // proxy-addr's walk, which is what Express runs: start at the socket
  // peer, step left through X-Forwarded-For while the address we're on
  // is a trusted proxy, and stop at the first one that isn't. The old
  // version took one entry further left than Express, which behind
  // Cloudflare is whatever the client typed into the header.
  function clientIp(socket) {
    const fwd = socket.handshake.headers["x-forwarded-for"];
    const hops = typeof fwd === "string"
      ? fwd.split(",").map((s) => s.trim()).filter(Boolean).reverse()
      : [];
    const addrs = [socket.handshake.address || null, ...hops];
    for (let i = 0; i < addrs.length - 1; i++) {
      if (!isTrustedProxy(addrs[i], i)) return addrs[i];
    }
    return addrs[addrs.length - 1];
  }

  // -----------------------------------------------------------
  // Rate limiters (per-judge for scores, per-(action,user) for
  // every other privileged event)
  // -----------------------------------------------------------
  const SCORE_LIMIT = { limit: 60, windowMs: 60 * 1000 };
  const scoreWindows = makeWindowLimiter();   // keyed on judgeId

  function judgeIsRateLimited(judgeId) {
    if (!judgeId) return false;
    return scoreWindows.limited(judgeId, SCORE_LIMIT);
  }

  const SOCKET_ACTION_LIMITS = {
    meet_hold:        { limit: 10, windowMs: 60 * 1000 },
    meet_resume:      { limit: 10, windowMs: 60 * 1000 },
    claim_event_control: { limit: 60, windowMs: 60 * 1000 },
    renew_event_control: { limit: 600, windowMs: 60 * 1000 },
    release_event_control: { limit: 120, windowMs: 60 * 1000 },
    set_active_diver: { limit: 60, windowMs: 60 * 1000 },
    referee_action:   { limit: 30, windowMs: 60 * 1000 },
    announce_score:   { limit: 30, windowMs: 60 * 1000 },
    // judge_signal: 30 toggles/min/judge, generous because a
    // judge might toggle on/off a few times legitimately, but
    // tight enough to stop a malicious client spamming the
    // Control Room with red flashes.
    judge_signal:     { limit: 30, windowMs: 60 * 1000 },
  };
  const actionWindows = makeWindowLimiter();   // keyed `${action}:${userId}`

  function socketActionRateLimited(action, userId) {
    const cfg = SOCKET_ACTION_LIMITS[action];
    if (!cfg || !userId) return false;
    return actionWindows.limited(`${action}:${userId}`, cfg);
  }

  // Per-IP limiter for the unauthenticated, expensive read events.
  // socketActionRateLimited above is keyed on userId and no-ops for
  // anonymous spectators/bridges (userId is null), so the public reads
  // that trigger real DB work need an IP-keyed guard of their own,
  // the socket analogue of server.js's HTTP exportLimiter. Today only
  // subscribe_venue qualifies: it runs the multi-CTE leaderboard build
  // in lib/venue-state.js. Cheap room-join reads (subscribe_event,
  // get_active_diver, get_meet_hold) don't touch the DB, so they're
  // left out, a connection cap is the right control for those. The one
  // exception is get_active_diver asked with an ack, which reads the live
  // dive's stored scores; that's capped per socket below rather than per
  // IP, because a whole venue of spectators can share one address and
  // they all reconnect together when the Wi-Fi blips.
  const SOCKET_IP_LIMITS = {
    subscribe_venue: { limit: 30, windowMs: 60 * 1000 },
  };
  const ipWindows = makeWindowLimiter();   // keyed `${action}:${ip}`

  function socketIpRateLimited(action, ip) {
    const cfg = SOCKET_IP_LIMITS[action];
    if (!cfg || !ip) return false;     // unknown IP → can't key, fail open
    return ipWindows.limited(`${action}:${ip}`, cfg);
  }

  // A scoreboard asks on opening an event and after each reconnect, so a
  // couple a minute is normal. 20 leaves room for someone flicking
  // between events and stops a loop hammering the pool.
  const LIVE_SCORES_LIMIT = { limit: 20, windowMs: 60 * 1000 };
  const liveScoreWindows = makeWindowLimiter();   // keyed on socket.id

  // What a keypad sends with submit_score, the idempotency hash covers
  // exactly these (see the handler).
  const SUBMISSION_FIELDS = [
    "event_id", "competitor_id", "round_number", "dive_id", "judge_id", "judge_number", "score",
  ];

  // How many event rooms one socket may sit in (see joinEvent).
  const MAX_EVENT_ROOMS = 50;

  // Per-IP concurrent connection cap. Defence-in-depth so a single
  // client can't open thousands of sockets to exhaust file descriptors
  // / memory. Generous by default because an entire venue of spectators
  // can share one NAT public IP; tune via MAX_SOCKETS_PER_IP
  // (0 disables the cap).
  const MAX_SOCKETS_PER_IP = (() => {
    const raw = process.env.MAX_SOCKETS_PER_IP;
    if (raw === undefined || raw === "") return 200;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : 200;
  })();
  const socketIpConnCounts = new Map();   // ip → live socket count

  // Periodic cleanup so the maps don't grow forever.
  const longestWindow = (limits) => Math.max(...Object.values(limits).map((c) => c.windowMs));
  setInterval(() => {
    scoreWindows.prune(SCORE_LIMIT.windowMs);
    actionWindows.prune(longestWindow(SOCKET_ACTION_LIMITS));
    ipWindows.prune(longestWindow(SOCKET_IP_LIMITS));
    liveScoreWindows.prune(LIVE_SCORES_LIMIT.windowMs);
  }, 5 * 60 * 1000).unref?.();

  // Who may drive an event from the Control Room. Same list for every
  // privileged event below; socketCanManageEvent only asks whether the
  // caller holds any of them, so order doesn't matter.
  const CONTROL_ROLES = ["meet_manager", "referee", "org_admin"];

  function ackWith(ack, body) {
    if (typeof ack === "function") ack(body);
  }

  // Front door for the Control Room events: can this socket drive the
  // event, and is it inside its rate budget? Authz goes first so someone
  // who can't drive the event never spends budget. Acks the refusal
  // itself, the handler just returns on false. announce_score has always
  // answered in its own words, hence `errors`.
  const GUARD_ERRORS = { unauthorized: "unauthorized", rateLimited: "rate_limited" };
  async function guardControl(socket, data, ack, action, errors = GUARD_ERRORS) {
    // Signed in, and not in maintenance (sysadmins pass). It emits its
    // own 'unauthorized' event; the ack says which of the two it was.
    if (!socketRequireRole(socket)) {
      ackWith(ack, { ok: false, error: socket.userId ? "maintenance" : errors.unauthorized });
      return false;
    }
    // A junk id used to go straight into the events lookup, and the
    // uuid cast error it threw took the whole process down (nothing
    // catches a rejected socket listener). Refuse it up front. Every id
    // check in this file is isUuid (lib/uuid), a string and a UUID: the
    // old String() test here waved through an array holding one UUID,
    // which socketCanManageEvent then refused anyway.
    if (!isUuid(data?.event_id)) {
      // Same 'unauthorized' event socketCanManageEvent sends for one, so
      // a client listening for refusals hears about this too.
      socket.emit("unauthorized", { reason: "bad_event_id" });
      ackWith(ack, { ok: false, error: errors.unauthorized });
      return false;
    }
    let allowed;
    try {
      allowed = await socketCanManageEvent(socket, data.event_id, CONTROL_ROLES);
    } catch (err) {
      // DB trouble (pool exhausted, say) mid-meet: refuse this one
      // action rather than let it bubble up and kill the server.
      console.error(`[${action}] authz check failed`, err.message);
      ackWith(ack, { ok: false, error: "server_error" });
      return false;
    }
    if (!allowed) {
      ackWith(ack, { ok: false, error: errors.unauthorized });
      return false;
    }
    if (socketActionRateLimited(action, socket.userId)) {
      ackWith(ack, { ok: false, error: errors.rateLimited });
      return false;
    }
    return true;
  }

  // The Control Room sends its roster row as the active diver, and the
  // roster is staff data: whether the entry is paid, the diver's org
  // ids, the dive-list row id, and the club name even while that club
  // is still waiting for its federation (lib/club-approvals.js keeps
  // those private until approved). This payload goes to every
  // spectator in the event room, so those come off here, server-side,
  // whatever a client sends.
  const PRIVATE_ACTIVE_FIELDS = ["paid_entry", "competitor_org_id", "competitor_org_name", "dive_list_id", "control_token"];
  async function publicActivePayload(data) {
    const out = { ...data };
    for (const k of PRIVATE_ACTIVE_FIELDS) delete out[k];
    if (out.club_name != null || out.club_code != null) {
      let clubPublic = false;
      if (isUuid(out.competitor_id)) {
        const r = await pool.query(
          `SELECT cl.status FROM users u JOIN clubs cl ON cl.id = u.club_id WHERE u.id = $1`,
          [out.competitor_id],
        );
        clubPublic = r.rows[0]?.status === "active";
      }
      if (!clubPublic) {
        out.club_name = null;
        out.club_code = null;
      }
    }
    return out;
  }

  // Push the event's current scoreboard_state to any venue bridge.
  // emitVenueState catches its own build errors, but it's async and most
  // callers don't await it, so a rejection used to go unhandled despite
  // the try/catch around the call. Catching here covers both.
  async function emitVenue(eventId, label) {
    try {
      await venueState.emitVenueState({
        io, pool, eventId,
        activePayload: activeDivers[eventId],
        onHoldReason: meetHolds[eventId]?.reason || null,
      });
    } catch (err) {
      console.error(`[${label}] venue emit failed`, err.message);
    }
  }

  // -----------------------------------------------------------
  // Connection
  // -----------------------------------------------------------
  io.on("connection", (socket) => {
    if (socket.nativeSessionExpires) {
      // Ticket expiry limits admission; the original session bounds connection
      // lifetime. Existing per-action token-version checks still revoke roles.
      const expiry = setTimeout(() => socket.disconnect(true),
        nativeSocketLifetimeMs(socket.nativeSessionExpires));
      expiry.unref?.();
      socket.once("disconnect", () => clearTimeout(expiry));
    }
    // Every async listener below goes through this. socket.io drops the
    // promise a listener returns, so a throw anywhere in a handler
    // (a DB error, a bad cast) became an unhandled rejection, and on
    // Node 20 that ends the process: every judge and Control Room
    // dropped at once. Now it's logged, and a caller that sent an ack
    // callback hears server_error instead of waiting for a timeout.
    // The ack is wrapped so a handler that already answered can't be
    // answered twice.
    function on(name, handler) {
      socket.on(name, async (data, ack) => {
        let answered = false;
        const once = typeof ack === "function"
          ? (body) => { if (answered) return; answered = true; ack(body); }
          : undefined;
        try {
          // Recheck authenticated reads as well as writes: a profile DOB
          // correction must not leave a revoked socket in privileged rooms.
          // Anonymous spectators keep their existing public access.
          // A role change since the last event just refreshes the
          // socket's roles in here, it doesn't count as revoked.
          if (socket.userId && !(await socketSessionOk(socket))) {
            once?.({ ok: false, error: "token_revoked" });
            socket.disconnect(true);
            return;
          }
          // UUIDs are case-insensitive in Postgres. Rooms, live state and
          // lease generations must use the same canonical event key.
          if (isUuid(data?.event_id)) data = { ...data, event_id: data.event_id.toLowerCase() };
          await withLanguage(() => resolveLocale({ user: { locale: socket.userLocale }, headers: socket.handshake?.headers }), () => handler(data, once));
        } catch (err) {
          console.error(`[socket ${name}]`, err.message);
          if (once && !answered) {
            try { once({ ok: false, error: "server_error" }); } catch { /* client gone */ }
          }
        }
      });
    }

    // Per-IP concurrent connection cap (defence-in-depth; 0 disables).
    // Count + reject before any wiring so a flood can't accumulate
    // handlers/rooms. The symmetric inc-here / dec-on-disconnect keeps
    // the map self-cleaning (entries drop to 0 and are deleted).
    if (MAX_SOCKETS_PER_IP > 0) {
      const ip = clientIp(socket);
      if (ip) {
        const n = (socketIpConnCounts.get(ip) || 0) + 1;
        if (n > MAX_SOCKETS_PER_IP) {
          socket.disconnect(true);
          return;
        }
        socketIpConnCounts.set(ip, n);
        socket._ipCounted = ip;
      }
    }
    console.log(`[Socket] Connected: ${socket.id}`);
    metrics?.socketConnections.inc();
    socket.on("disconnect", () => {
      metrics?.socketConnections.dec();
      if (socket._ipCounted) {
        const n = (socketIpConnCounts.get(socket._ipCounted) || 1) - 1;
        if (n <= 0) socketIpConnCounts.delete(socket._ipCounted);
        else socketIpConnCounts.set(socket._ipCounted, n);
      }
      // Release any event-control leases this socket held so the events
      // are free for another operator to claim.
      eventControl.disconnect(socket.id);
      console.log(`[Socket] Disconnected: ${socket.id}`);
    });

    // Per-user room: the push engine `io.to(\`user:<id>\`)` fans
    // an in-app banner out to every open SPA tab the user has.
    // Also doubles as the routing key for any future direct-to-
    // user broadcast (judge calls, dive-on-deck nudges, etc.).
    if (socket.userId) {
      socket.join(`user:${socket.userId}`);
      // Org-wide notices (event_status_changed for the dashboard pulse)
      // go to the org's room rather than to every socket on the box.
      if (socket.userOrgId) socket.join(`org:${socket.userOrgId}`);
      if (socket.userIsSystemAdmin) socket.join("sysadmins");
    }

    // SPA banner click → mark the notifications row 'acknowledged'
    // via the engine. Idempotent; cross-user attempts no-op
    // because the engine scopes the UPDATE to user_id.
    //
    // It's still a write, so maintenance mode drops it the way the
    // HTTP twin (POST /api/notifications/:id/acknowledge) gets a 503.
    on("notification:ack", async (data) => {
      if (!socket.userId || !data?.id || !push) return;
      if (socketMaintenanceBlocked(socket)) return;
      try {
        await push.acknowledgeNotification(data.id, socket.userId);
      } catch (err) {
        console.error("[notification:ack]", err.message);
      }
    });

    // Helper: clients join `event:${id}` rooms when they
    // subscribe to an event (via get_active_diver, get_meet_hold,
    // or by explicit `subscribe_event`). Anonymous, so it's fenced: the
    // id has to look like an event id, and one socket sits in at most
    // MAX_EVENT_ROOMS of them. Before, any string made a room, and one
    // socket looping unique ids ate a couple of hundred MB in seconds.
    //
    // Past the cap the room touched longest ago gets dropped instead of
    // the new join being refused. The SPA's socket lasts the whole
    // session and never leaves a room, so a scoreboard left up on a TV
    // over a two-day meet (or an operator who never reloads) walks past
    // 50 events, and a hard cap froze live updates for every event after
    // that. The Set keeps insertion order and a rejoin moves the id to
    // the back, so the one that goes is the one nobody has asked about
    // for longest. Returns whether the socket is (now) in the room.
    const joinedEvents = new Set();
    function joinEvent(eventId) {
      if (!isUuid(eventId)) return false;
      joinedEvents.delete(eventId);
      if (joinedEvents.size >= MAX_EVENT_ROOMS) {
        const oldest = joinedEvents.values().next().value;
        joinedEvents.delete(oldest);
        socket.leave(`event:${oldest}`);
      }
      joinedEvents.add(eventId);
      socket.join(`event:${eventId}`);
      return true;
    }
    on("subscribe_event", (data) => { joinEvent(data?.event_id); });

    // Claims never steal a live lease implicitly. Referee calls and holds keep
    // their independent role gates; the lease only fences event progression.
    const owner = (data) => ({ socketId: socket.id, userId: socket.userId, token: data?.control_token });
    on("claim_event_control", async (data, ack) => {
      if (!(await guardControl(socket, data, ack, "claim_event_control"))) return;
      await eventControl.run(data.event_id, async () => {
        if (socket.disconnected) return;
        const live = await pool.query("SELECT status FROM events WHERE id = $1", [data.event_id]);
        if (live.rows[0]?.status !== "Live") {
          ackWith(ack, { ok: false, error: "event_not_live" });
          return;
        }
        if (socket.disconnected) { ackWith(ack, { ok: false, error: "control_lost" }); return; }
        const result = eventControl.claim(data.event_id, {
          ...owner(data), modern: data.protocol === 2, takeover: data.takeover === true,
        });
        if (!result.ok) {
          const body = { event_id: data.event_id, sameUser: result.previous.userId === socket.userId };
          socket.emit("event_control_conflict", body);
          io.to(result.previous.socketId).emit("event_control_contested", body);
          ackWith(ack, { ok: false, error: "control_conflict", ...body });
          return;
        }
        if (result.previous && result.previous.socketId !== socket.id) {
          io.to(result.previous.socketId).emit("event_control_lost", { event_id: data.event_id });
        }
        const body = { event_id: data.event_id, control_token: result.lease.token, lease_ms: result.lease.modern ? LEASE_MS : null };
        socket.emit("event_control_granted", body);
        ackWith(ack, { ok: true, ...body, active: activeDivers[data.event_id] || null });
      });
    });
    on("renew_event_control", async (data, ack) => {
      if (!(await guardControl(socket, data, ack, "renew_event_control"))) return;
      await eventControl.run(data.event_id, () => {
        const ok = !socket.disconnected && eventControl.renew(data.event_id, owner(data));
        ackWith(ack, { ok, ...(ok ? { lease_ms: LEASE_MS } : { error: "control_lost" }) });
      });
    });
    on("release_event_control", async (data, ack) => {
      if (!(await guardControl(socket, data, ack, "release_event_control"))) return;
      await eventControl.run(data.event_id, () => {
        const ok = eventControl.release(data.event_id, owner(data));
        ackWith(ack, { ok, ...(ok ? {} : { error: "control_lost" }) });
      });
    });

    // Venue bridge subscription. Hardware bridges (Daktronics,
    // Colorado Time Systems, OmegaTiming, etc.) join `venue:<id>`
    // rooms to receive canonical `venue.scoreboard_state` payloads.
    // See lib/venue-state.js for the spec + wire shape.
    //
    // No auth gate here, a bridge runs inside the venue's own LAN
    // and the venue operator chose to install it. Adding a
    // dedicated bridge token would harden against curious public
    // clients but doesn't change the security posture (the same
    // data is on the public scoreboard already).
    function joinVenue(eventId) {
      if (!eventId) return;
      socket.join(`venue:${eventId}`);
    }
    on("subscribe_venue", async (data) => {
      const eventId = data?.event_id;
      // Validate shape before any work: events.id is a UUID, so a
      // malformed id is junk, reject it without joining a room or
      // touching the DB. (Also short-circuits a missing id.)
      if (!isUuid(eventId)) return;
      // Per-IP throttle. subscribe_venue triggers emitVenueState, which
      // runs the most expensive query in the app (the multi-CTE
      // leaderboard build in lib/venue-state.js). The per-(action,user)
      // limiter no-ops for anonymous bridges, so guard on IP here just
      // like the HTTP exportLimiter guards expensive anonymous reads. A
      // real bridge subscribes a handful of times on (re)connect, far
      // below 30/min/IP; a spam loop is far above it.
      if (socketIpRateLimited("subscribe_venue", clientIp(socket))) return;
      joinVenue(eventId);
      // Immediately emit a fresh snapshot so the bridge has full
      // state to render, important after a bridge restart.
      await emitVenue(eventId, "subscribe_venue");
    });

    // Bring a reconnecting Control Room or judge back up to speed with
    // the events they're running. This used to replay every event's
    // live diver to every socket, anonymous ones included: all orgs,
    // rehearsals too, and a judge's keypad flipped through other meets'
    // divers on every reconnect. Now it's the events this user judges
    // on, or drives (a control role in the host org), or everything for
    // a sysadmin. Anyone else asks per event with get_active_diver,
    // which the scoreboard and the other views already do.
    replayOwnActiveDivers().catch((err) =>
      console.error("[connection] active-diver replay failed", err.message));
    async function replayOwnActiveDivers() {
      if (!socket.userId) return;
      const ids = Object.keys(activeDivers).filter(isUuid);
      if (!ids.length) return;
      const drives = CONTROL_ROLES.some((r) => (socket.userOrgRoles || []).includes(r));
      const r = await pool.query(
        `SELECT e.id FROM events e
          WHERE e.id = ANY($1::uuid[])
            AND ($2::boolean
                 OR ($3::boolean AND e.org_id = $4)
                 OR EXISTS (SELECT 1 FROM event_judges ej
                             WHERE ej.event_id = e.id AND ej.judge_id = $5))`,
        [ids, !!socket.userIsSystemAdmin, drives, socket.userOrgId || null, socket.userId],
      );
      for (const row of r.rows) {
        if (activeDivers[row.id]) socket.emit("state_update", activeDivers[row.id]);
      }
    }

    on("set_active_diver", async (data, ack) => {
      if (!(await guardControl(socket, data, ack, "set_active_diver"))) return;
      await eventControl.run(data.event_id, async () => {
        const live = await pool.query("SELECT status FROM events WHERE id = $1", [data.event_id]);
        if (live.rows[0]?.status !== "Live") {
          ackWith(ack, { ok: false, error: "event_not_live" });
          return;
        }
        // A legacy outbox must not acquire a free event or replay a command
        // from before this connection claimed it. New clients use generations.
        const lease = eventControl.get(data.event_id);
        if (lease && !lease.modern && data.actor_local_time != null) {
          const sentAt = typeof data.actor_local_time === "string" ? Date.parse(data.actor_local_time) : NaN;
          if (!Number.isFinite(sentAt) || sentAt < lease.grantedAt || sentAt > Date.now()) {
            ackWith(ack, { ok: false, error: "control_lost", message: serviceText('Update the app and take control again; a queued or clock-skewed progression command was refused.') });
            return;
          }
        }
        if (socket.disconnected || !eventControl.owns(data.event_id, owner(data))) {
          ackWith(ack, { ok: false, error: "control_lost" });
          return;
        }
        if (meetHolds[data.event_id]) {
          ackWith(ack, { ok: false, error: "event_held" });
          return;
        }
        // What goes out, gets replayed to late joiners and is kept in
        // event_live_state is the public copy, not the Control Room's
        // roster row as sent.
        const payload = await publicActivePayload(data);
        if (socket.disconnected || !eventControl.owns(data.event_id, owner(data)) || meetHolds[data.event_id]) {
          ackWith(ack, { ok: false, error: meetHolds[data.event_id] ? "event_held" : "control_lost" });
          return;
        }
        activeDivers[payload.event_id] = payload;
        // Write-through to event_live_state so a server
        // restart picks the same diver back up on rehydrate.
        if (typeof persistActiveDiver === "function") {
          await persistActiveDiver(payload.event_id, payload);
        }
        await emitResult(io, pool, payload.event_id, "state_update", payload);

        // Fire-and-forget coach alerts. The fan-out helper looks
        // ahead N=dives_ahead slots from this new active diver and
        // pushes "your diver is up next" to coaches whose linked
        // divers land in the window. Per-process in-memory dedupe
        // prevents double-fires when the operator re-emits state.
        // Errors logged but never propagate, score path stays clean.
        if (push) {
          try {
            require("../lib/coach-alerts")
              .maybeNotifyCoachesOfNextDivers({ pool, push }, payload.event_id, payload);
          } catch (err) {
            console.error("[set_active_diver] coach alert hook failed", err.message);
          }
        }

        // Venue scoreboard state: fan out to any connected
        // hardware bridge in this event's venue room. See
        // lib/venue-state.js for the wire shape. activeDivers now holds
        // the payload, so that's the active diver it sends.
        emitVenue(payload.event_id, "set_active_diver");
        ackWith(ack, { ok: true });
      });
    });

    // Asked with an ack, the reply also carries the scores already stored
    // for the dive on the board. The scoreboard only ever got its judge
    // pills from score_received, so a spectator who opened it mid-dive, or
    // whose phone dropped the socket for a few seconds, never saw the
    // judges already in, and that dive never got a total. The judge keypad
    // and the Control Room ask without an ack and skip the scores query.
    //
    // These are the numbers the room heard as score_received, so a public
    // event gives nothing away. They are stored scores though, so they
    // follow the scoreboard's own rule (lib/event-visibility): Live and
    // Completed for anyone, before that only the host or a participating
    // org. state_update goes first, so the client knows the dive by the
    // time the reply lands.
    on("get_active_diver", async (data, ack) => {
      if (!joinEvent(data?.event_id)) return;
      const state = activeDivers[data.event_id];
      if (state && liveScoreWindows.limited(socket.id, LIVE_SCORES_LIMIT)) {
        ackWith(ack, { ok: false, error: "rate_limited" });
        return;
      }
      const [staff] = state ? await officialSockets(pool,data.event_id,[socket]) : [];
      const snapshot = state && !staff ? await spectatorPacket(pool,data.event_id,"state_update",state) : state;
      if (snapshot) socket.emit("state_update", snapshot);
      if (typeof ack !== "function") return;
      const reply=await liveDiveScores(data.event_id,state);
      if (reply?.competitor_id && snapshot) reply.competitor_id=snapshot.competitor_id;
      ack(reply);
    });

    async function liveDiveScores(eventId, state) {
      const round = Number(state?.round_number);
      if (!state || !isUuid(state.competitor_id) || !Number.isInteger(round) || round < 1) {
        return { ok: true, scores: null };
      }
      const ev = await pool.query("SELECT id, org_id, status FROM events WHERE id = $1", [eventId]);
      const viewer = socket.userId
        ? { id: socket.userId, org_id: socket.userOrgId, is_system_admin: !!socket.userIsSystemAdmin }
        : null;
      if (!ev.rows.length || !(await canSeeEvent(pool, ev.rows[0], viewer))) {
        return { ok: false, error: "not_found" };
      }
      return {
        ok: true,
        event_id: eventId,
        competitor_id: state.competitor_id,
        round_number: round,
        scores: await storedDiveScores(pool, { eventId, competitorId: state.competitor_id, roundNumber: round }),
      };
    }

    // -----------------------------------------------------------
    // submit_score: fully transactional. Prior-row read with
    // FOR UPDATE → upsert → audit insert, all in one txn so the
    // audit row is durable iff the score is. Sysadmin policy:
    // even sysadmins must be on the panel; judge_number always
    // comes from the DB row, never from the wire. dive_id
    // resolved server-side from competitor_dive_lists so a stale
    // client can't smuggle in the wrong dive's DD.
    //
    // Offline-resilience: clients using src/lib/outbox.js include
    // an `idempotency_key` (UUID v4) + `actor_local_time` (ISO
    // string of the judge's tap moment). The idempotency layer
    // caches the response so an outbox retry doesn't double-apply
    // and the audit row records both clocks (migration 054). See
    // docs/offline-p1-design.md §2 for the full design.
    // -----------------------------------------------------------
    on("submit_score", async (data, ack) => {
      // Socket.IO ack callback (3rd argument). When the client
      // uses the outbox drain protocol, it provides a callback to
      // correlate "my submit" with "the server confirmed mine",
      // tuple-matching the room broadcast would be racy when
      // multiple devices submit for the same diver. Legacy clients
      // (no outbox) pass no callback; safeAck is a no-op for them.
      const safeAck = (response) => {
        if (typeof ack === "function") {
          try { ack(response); } catch (err) {
            console.error("[submit_score] ack failed:", err.message);
          }
        }
      };

      // Tiny helper so the metric increment doesn't get
      // forgotten alongside any of the eight rejection paths. The
      // helper also calls safeAck so a single rejection path
      // delivers both the broadcast event and the per-submit ack.
      const reject = (reason, extra) => {
        metrics?.scoresRejected.inc({ reason });
        socket.emit("score_rejected", { reason, ...(extra || {}) });
        safeAck({ ok: false, error: reason, ...(extra || {}) });
      };

      if (!socket.userId) {
        reject("not_authenticated", { message: serviceText('You must be signed in to submit scores.') });
        return;
      }
      // Maintenance lockdown: the socket side of maintenanceGate, and a
      // read-only one, scores included. The outbox gets a real answer so
      // it doesn't sit out its timeout. The mark isn't lost: the judge's
      // outbox keeps it and retries a few times with backoff, and if
      // maintenance outlasts those it parks the entry as failed, where
      // the judge can send it again by hand. It won't land by itself once
      // a long lockdown lifts, hence the wording below.
      if (!socketRequireRole(socket)) {
        reject("maintenance", { message: serviceText('DivingHQ is in maintenance mode, so scores can\'t be saved right now. Your score is kept on this device; send it again once maintenance is over.') });
        return;
      }
      const judgeId = socket.userId;
      const roles = socket.userOrgRoles || [];
      if (!socket.userIsSystemAdmin
          && !roles.includes("judge")
          && !roles.includes("referee")) {
        reject("insufficient_role");
        return;
      }
      // Re-check revocation on this long-lived socket. The handshake
      // ran once, but a judge whose account is suspended or whose
      // token_version is bumped mid-meet (while still seated on the
      // panel) must lose submit immediately, not at next reconnect.
      // O(1) via the 30s auth-state cache. Mirrors socketCanManageEvent.
      if (typeof socket.userTokenVersion === "number"
          && !(await socketSessionOk(socket))) {
        reject("token_revoked", { message: serviceText('Your session was revoked — please sign in again.') });
        socket.disconnect(true);
        return;
      }
      // Both ids are uuids; a malformed one is a bad payload, not a
      // server_error out of the cast inside the transaction. An array
      // holding one uuid is malformed too (it used to pass a String()
      // test and fail in the cast).
      if (!isUuid(data?.event_id) || !isUuid(data?.competitor_id)) {
        reject("bad_payload");
        return;
      }
      const round = Number(data.round_number);
      if (!Number.isInteger(round) || round < 1) {
        reject("bad_round");
        return;
      }
      if (!isValidScore(data.score)) {
        reject("bad_score", { message: serviceText('Score must be between 0 and 10 in 0.5 increments.') });
        return;
      }
      if (judgeIsRateLimited(judgeId)) {
        console.warn(`[Score] Rate limit exceeded for judge ${judgeId}`);
        reject("rate_limited", { message: serviceText('Slow down — too many submissions in the last minute.') });
        return;
      }
      // The judge's award as sent. `score` is what gets stored, which a
      // referee call on the dive can bring down (see below).
      const award = Number(data.score);
      let score = award;
      let refereeNote = null;

      // Idempotency check. When the client sends an idempotency_key
      // (outbox mode), look up any cached response BEFORE doing DB
      // work. The hash covers the fields the keypad sends
      // (SUBMISSION_FIELDS) and nothing else, so the key and
      // actor_local_time stay out and a retry with a different
      // wall-clock claim still matches. It used to hash the whole client
      // object, recursively, and a payload nested 20k deep blew the stack.
      // Same fields and values as before for a real keypad, so hashes
      // cached before this change still match.
      const idempotencyKey = data.idempotency_key;
      // An ISO string from the outbox, or nothing. Anything else would go
      // to pg as JSON and back out on the conflict broadcast.
      const actorLocalTime = typeof data.actor_local_time === "string" && data.actor_local_time
        ? data.actor_local_time
        : null;
      let payloadHash = null;
      if (idempotencyKey) {
        const payloadForHash = {};
        for (const k of SUBMISSION_FIELDS) {
          const v = data[k];
          if (v !== undefined && (v === null || typeof v !== "object")) payloadForHash[k] = v;
        }
        payloadHash = idem.hashPayload(payloadForHash);
        const cached = await idem.socketCheck(idempotencyKey, judgeId, payloadHash);
        if (cached?.error) {
          reject(cached.error, { status: cached.status });
          return;
        }
        if (cached) {
          // Cache hit, replay the success ack to THIS socket only.
          // The original room broadcast already fired on the first
          // submission; replaying it would double-broadcast.
          socket.emit("score_received", cached.response_body);
          // A sync that lost to a manual entry was acked with
          // superseded_by up top, so the replay says it the same way.
          const supersededBy = cached.response_body?.superseded_by;
          safeAck({
            ok: true, response: cached.response_body, replay: true,
            ...(supersededBy ? { superseded_by: supersededBy } : {}),
          });
          return;
        }
      }

      const client = await pool.connect();
      let scoreId, judgeNumber, oldScore = null, isInsert = true;
      try {
        await client.query("BEGIN");

        // events.status rides along on the panel lookup so the
        // Live gate below costs no extra round-trip.
        const jnRes = await client.query(
          `SELECT ej.judge_number, e.status AS event_status
           FROM event_judges ej
           JOIN events e ON e.id = ej.event_id
           WHERE ej.event_id = $1 AND ej.judge_id = $2`,
          [data.event_id, judgeId],
        );
        if (!jnRes.rows.length) {
          await client.query("ROLLBACK");
          reject("not_on_panel", { message: serviceText('You\'re not on the judging panel for this event.') });
          return;
        }
        // Scores only land while the event is Live. Without this a
        // panel judge could write into an Upcoming event or
        // overwrite a finalised Completed one (stale keypad tab,
        // late outbox replay after finalise).
        if (jnRes.rows[0].event_status !== "Live") {
          await client.query("ROLLBACK");
          reject("event_not_live", { message: serviceText('Scores can only be submitted while the event is Live.') });
          return;
        }
        judgeNumber = jnRes.rows[0].judge_number;

        // FOR SHARE so a referee call on this dive can't commit between
        // this read and our write: applyRefereeAction updates this row
        // first, so one of the two always waits for the other.
        const dvRes = await client.query(
          `SELECT dive_id, referee_call, referee_cap FROM competitor_dive_lists
           WHERE event_id = $1 AND competitor_id = $2 AND round_number = $3
           FOR SHARE`,
          [data.event_id, data.competitor_id, round],
        );
        // dive_id comes from the server-side dive list ONLY. When
        // the diver has no row for this round, store NULL and let
        // the operator fix the list. Falling back to the wire
        // value would let a stale client smuggle in the wrong
        // dive's DD.
        const resolvedDiveId = dvRes.rows[0]?.dive_id ?? null;

        // A referee call made before this award landed still holds it
        // (migration 102). WA 8.6.6: a failed dive gets 0 points. WA
        // 8.4.7: after a declared maximum, a higher award counts as the
        // maximum. The referee usually calls it before the panel has
        // scored, so this is the normal path, not a race.
        const call = dvRes.rows[0]?.referee_call || null;
        if (call === "failed") {
          score = 0;
        } else if (call === "cap") {
          const cap = Number(dvRes.rows[0].referee_cap);
          if (Number.isFinite(cap) && score > cap) score = cap;
        }
        if (score !== award) {
          const label = call === "cap" ? `referee:cap(${Number(dvRes.rows[0].referee_cap)})` : `referee:${call}`;
          refereeNote = serviceText('{0}: award of {1} held to {2}', label, award, score);
        }

        const prior = await client.query(
          `SELECT id, score, score_source, status FROM scores
           WHERE event_id=$1 AND competitor_id=$2 AND round_number=$3 AND judge_id=$4
           FOR UPDATE`,
          [data.event_id, data.competitor_id, round, judgeId],
        );
        const existing = prior.rows[0] || null;
        isInsert = !existing;
        oldScore = existing ? Number(existing.score) : null;
        // A row the referee set aside for a redive. Scoring it again is a
        // change even when the mark comes out the same: the row goes back
        // to active and the new dive counts. Without this a judge who gave
        // the same 7.5 twice left nothing on the audit log after the
        // referee's marker, as if they'd never scored the new dive.
        const wasRedive = existing?.status === "redive";

        // Manual-fallback reconciliation (P5). If an operator
        // already typed this judge's score during an outage, the
        // existing row has score_source='manual_entry'. Two cases:
        //
        //   * Match  → silently confirm. Update source to
        //              'manual_then_reconciled'; the audit row
        //              captures the digital sync arrival.
        //   * Mismatch → operator wins (MANUAL-VS-SYNC-001). The
        //                judge's digital sync is rejected with a
        //                conflict_pending event so the review tray
        //                surfaces the mismatch for the referee.
        //
        // Not on a row the referee set aside, though. The operator's mark
        // there was for the dive that got thrown out, so there's nothing
        // to reconcile: the judge is scoring the new dive, and that goes
        // in through the upsert below like any other re-score. This used
        // to refuse a different mark as a clash and leave the row set
        // aside, so the dive never finished.
        let reconciledManual = false;
        if (existing && existing.score_source === "manual_entry" && !wasRedive) {
          if (oldScore === score) {
            // Same value, reconcile by flipping the source.
            await client.query(
              `UPDATE scores SET score_source = 'manual_then_reconciled',
                                 actor_local_time = $2
               WHERE id = $1`,
              [existing.id, actorLocalTime],
            );
            scoreId = existing.id;
            reconciledManual = true;
          } else {
            // Different value, operator's manual entry wins. We
            // DON'T update the score; we audit-log the rejected
            // digital sync and emit conflict_pending for the
            // operator's review tray.
            await insertScoreAudit(client, {
              scoreId: existing.id, eventId: data.event_id, competitorId: data.competitor_id,
              judgeId, round, action: "rejected_duplicate",
              // old = the operator's manual value, new = the judge's late
              // sync, which is the one being rejected.
              oldScore, newScore: score,
              actorId: socket.userId, ip: clientIp(socket),
              userAgent: socket.handshake.headers["user-agent"] || null,
              reason: serviceText('P5 reconciliation: judge digital sync differs from manual entry; operator value retained'),
              actorLocalTime, committedNow: true,
            });
            await client.query("COMMIT");
            // Emit conflict so the operator can see the mismatch.
            await emitResult(io, pool, data.event_id, "conflict_pending", {
              conflict_id: existing.id,
              action_type: "submit_score_vs_manual_entry",
              actor_id: judgeId,
              actor_local_time: actorLocalTime,
              target: {
                event_id: data.event_id,
                competitor_id: data.competitor_id,
                round_number: round,
                judge_id: judgeId,
              },
              existing_value: { score: oldScore, source: "manual_entry" },
              proposed_value: { score, source: "judge_direct" },
              resolution_required_by: "operator",
              created_at: new Date().toISOString(),
            });
            // Tell the judge their sync landed but was superseded, and
            // ack it: the outbox only marks an entry synced on an ack,
            // so without one it timed out and retried up to five times,
            // each retry logging another rejected_duplicate and another
            // conflict_pending. The idempotency cache makes a retry
            // replay this answer instead. The operator decides via the
            // review tray.
            const supersededBody = {
              event_id: data.event_id,
              competitor_id: data.competitor_id,
              round_number: round,
              dive_id: undefined,
              judge_id: judgeId,
              judge_number: judgeNumber,
              score: oldScore,            // canonical = operator value
              superseded_by: "manual_entry",
            };
            socket.emit("score_received", supersededBody);
            safeAck({ ok: true, response: supersededBody, superseded_by: "manual_entry" });
            if (idempotencyKey && payloadHash) {
              idem.socketStore(
                idempotencyKey, judgeId, "submit_score",
                payloadHash, 200, supersededBody,
              );
            }
            metrics?.scoresSubmitted.inc();
            return;
          }
        }

        // actor_local_time captures the judge's tap moment (when
        // the client outbox stamped the entry). Falls back to NULL
        // for legacy clients that don't use the outbox.
        //
        // Skip the UPSERT when we already handled the reconciliation
        // branch above (the row exists with the correct value;
        // we just flipped score_source).
        //
        // Over a set-aside row the mark is the judge's own from here on,
        // so the source goes back to judge_direct even if the operator
        // typed the old one. Left as manual_entry, the judge's next fix
        // would be refused as a clash with the operator, whose mark is
        // long gone by then.
        if (!reconciledManual) {
          const upsert = await client.query(
            `INSERT INTO scores (event_id, competitor_id, judge_id, dive_id, round_number, score, actor_local_time)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (event_id, competitor_id, round_number, judge_id)
             DO UPDATE SET score = EXCLUDED.score, status = 'active',
                           actor_local_time = EXCLUDED.actor_local_time,
                           score_source = CASE WHEN $8::boolean THEN 'judge_direct'
                                               ELSE scores.score_source END
             RETURNING id`,
            [
              data.event_id, data.competitor_id, judgeId,
              resolvedDiveId, round, score, actorLocalTime, wasRedive,
            ],
          );
          scoreId = upsert.rows[0].id;
        }

        if (isInsert || oldScore !== score || reconciledManual || wasRedive) {
          // Audit row records both clocks (migration 054). For
          // legacy online-only clients actor_local_time is NULL and
          // server_committed_at is now(), those rows look like the
          // pre-outbox world. For outbox clients both are populated.
          // For reconciled manual entries the action is 'reconcile'
          // so audit queries can spot the merge cleanly.
          const auditAction = reconciledManual
            ? "reconcile_manual"
            : (isInsert ? "insert" : "update");
          await insertScoreAudit(client, {
            scoreId, eventId: data.event_id, competitorId: data.competitor_id,
            judgeId, round, action: auditAction,
            oldScore, newScore: score,
            actorId: socket.userId, ip: clientIp(socket),
            userAgent: socket.handshake.headers["user-agent"] || null,
            reason: rescoreReason({ wasRedive, note: refereeNote }),
            actorLocalTime, committedNow: true,
          });
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        console.error("[Score Persist Error]", err.message);
        reject("server_error");
        return;
      } finally {
        client.release();
      }

      metrics?.scoresSubmitted.inc();

      // Invalidate the cached scoreboard payload so the next
      // /api/scoreboard read rebuilds with this score included.
      // The TTL would otherwise let viewers stay 5s stale.
      scoreboardCache?.invalidate(data.event_id);

      // Build the score_received payload once so we can both
      // broadcast it AND cache it in idempotency_keys. Caching the
      // exact payload (not just "ok: true") means a replay can
      // tell the judge's UI the same details the original got.
      // Built from what the server checked, never by spreading the
      // client's object: that echoed arbitrary junk to the whole room
      // (the encoder walks it recursively, so a deep enough one crashed
      // the emit) and sent the raw score, say null, while 0 was stored.
      const scoreReceivedBody = {
        event_id: data.event_id,
        competitor_id: data.competitor_id,
        round_number: round,
        score,                        // what was stored, after any referee call
        judge_id: judgeId,
        judge_number: judgeNumber,
      };
      await emitResult(io, pool, data.event_id, "score_received", scoreReceivedBody);
      // Per-submit ack to the originating socket. The outbox
      // drain protocol resolves its pending entry on this ack;
      // legacy clients (no outbox) ignore it.
      safeAck({ ok: true, response: scoreReceivedBody });

      // Cache the response for outbox retries. Fire-and-forget;
      // failures log + continue. The judge's UI doesn't wait for
      // this to complete, the broadcast above is the user-facing
      // ack.
      if (idempotencyKey && payloadHash) {
        idem.socketStore(
          idempotencyKey, judgeId, "submit_score",
          payloadHash, 200, scoreReceivedBody,
        );
      }

      // Venue bridge fan-out: refresh the scoreboard_state for
      // hardware boards every time a judge submits.
      if (data.event_id) emitVenue(data.event_id, "submit_score");

      // A new score can only raise a book. One that replaced a score
      // already there (a corrected score, a judge scoring again after a
      // redive) can lower it, or raise a mark the dive itself set, so
      // those replay the dive's books instead.
      announceRecords({ pool,
        checkAndApplyRecords,
        recomputeRecordKeys: isInsert ? null : recomputeRecordKeys,
        io, scoreboardCache,
        eventId:      data.event_id,
        competitorId: data.competitor_id,
        roundNumber:  round,
      });
    });

    on("announce_score", async (data, ack) => {
      if (!(await guardControl(socket, data, ack, "announce_score",
                               { unauthorized: "not authorised", rateLimited: "rate limited" }))) return;
      await emitResult(io, pool, data.event_id, "final_score_announced", data);
      // Venue bridges want the post-final state: dive_total is now
      // present, running_total + rank updated, leaderboard reshuffled.
      if (data.event_id) emitVenue(data.event_id, "announce_score");
      ackWith(ack, { ok: true });
    });

    // -----------------------------------------------------------
    // judge_signal: judge taps "Signal Referee" on the keypad
    // (e.g. didn't see the dive, wants a re-dive review,
    // disagrees with the scoreboard). Server validates the
    // sender is a judge on this event's panel, then rebroadcasts
    // to the event room. Control Room highlights the judge's
    // tile in red until the next state_update or another signal
    // toggling it off.
    //
    // judge_id + judge_number come from the server's view of
    // event_judges, never from the wire, same posture as
    // submit_score.
    // -----------------------------------------------------------
    on("judge_signal", async (data) => {
      if (!socketRequireRole(socket)) return;
      if (socketActionRateLimited("judge_signal", socket.userId)) return;
      if (typeof socket.userTokenVersion === "number"
          && !(await socketSessionOk(socket))) {
        socket.disconnect(true);
        return;
      }
      // Same id check as submit_score. competitor_id goes straight back
      // out to the whole room below, so it has to be a real id and not
      // whatever object or megabyte string a keypad sent.
      if (!isUuid(data?.event_id) || !isUuid(data?.competitor_id)) return;
      const round = Number(data.round_number);
      if (!Number.isInteger(round) || round < 1) return;
      try {
        const r = await pool.query(
          `SELECT judge_number FROM event_judges
           WHERE event_id = $1 AND judge_id = $2`,
          [data.event_id, socket.userId],
        );
        if (!r.rows.length) return;        // not on this panel
        const judgeNumber = r.rows[0].judge_number;
        await emitResult(io, pool, data.event_id, "judge_signal", {
          event_id:      data.event_id,
          competitor_id: data.competitor_id,
          round_number:  round,
          judge_id:      socket.userId,
          judge_number:  judgeNumber,
          signaled:      !!data.signaled,
        });
      } catch (err) {
        console.error("[Judge Signal Error]", err.message);
      }
    });

    // -----------------------------------------------------------
    // Referee actions: UPDATE the actual scores AND persist to
    // score_audit_log. 'failed' → 0; 'cap' → LEAST(score, cap);
    // 'redive' → no score change (new dive overwrites via
    // submit_score on the same UNIQUE key).
    // -----------------------------------------------------------
    // Resolves { ok: true, capValue } when the action landed, otherwise
    // { ok: false, error } (and referee_action_rejected has gone to the
    // socket where there's a reason worth telling it).
    const REFEREE_FAILED = { ok: false, error: "action_failed" };
    async function applyRefereeAction(action, data, actorUserId) {
      // The ids go back out to the whole room once the call lands, so
      // they have to be real ids (guardControl already checked event_id).
      if (!isUuid(data?.event_id) || !isUuid(data?.competitor_id)) return REFEREE_FAILED;
      // Validate round_number is a positive integer, matching the
      // submit_score / judge_signal paths. Previously only truthiness
      // was checked, so a malformed value reached the parameterized
      // UPDATE and surfaced as a confusing 500 instead of a clean
      // rejection, an inconsistent input surface across the three
      // score-mutation paths.
      const round = Number(data.round_number);
      if (!Number.isInteger(round) || round < 1) {
        socket.emit("referee_action_rejected", { reason: "bad_round" });
        return REFEREE_FAILED;
      }
      // Use the coerced integer downstream so a value like "3.0"
      // (passes the integer check but fails a Postgres int cast)
      // can't reach the parameterized queries below.
      data.round_number = round;
      let capValue = 2.0;
      if (action === "cap") {
        const raw = Number(data.cap_value);
        if (!Number.isFinite(raw) || raw < 0 || raw > 10) {
          socket.emit("referee_action_rejected", {
            reason: "bad_cap_value",
            message: serviceText('cap_value must be between 0 and 10.'),
          });
          return REFEREE_FAILED;
        }
        capValue = raw;
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Live events only, same as submit_score. Otherwise a referee
        // could fail, cap or redive a dive in a finalised event and move
        // the published results and record books after the fact. FOR
        // SHARE holds the status still until this commits.
        const ev = await client.query("SELECT status FROM events WHERE id = $1 FOR SHARE", [data.event_id]);
        if (ev.rows[0]?.status !== "Live") {
          await client.query("ROLLBACK");
          socket.emit("referee_action_rejected", {
            reason: "event_not_live",
            message: serviceText('Referee actions only apply while the event is Live.'),
          });
          return { ok: false, error: "event_not_live" };
        }
        const auditReason = `referee:${action}` + (action === "cap" ? `(${capValue})` : "");
        // Keep the call on the dive (migration 102) so awards that land
        // after it are held to it as well, in submit_score. A redive
        // clears it: that's a fresh dive. This goes first, before the
        // scores, so a judge's submit reading the row FOR SHARE either
        // waits for this call or is already in when we update below.
        await client.query(
          `UPDATE competitor_dive_lists
              SET referee_call = $4, referee_cap = $5
            WHERE event_id = $1 AND competitor_id = $2 AND round_number = $3`,
          [
            data.event_id, data.competitor_id, data.round_number,
            action === "redive" ? null : action,
            action === "cap" ? capValue : null,
          ],
        );
        let audited;
        if (action === "failed") {
          audited = await client.query(
            `WITH prior AS (
               SELECT id, score AS old_score
               FROM scores
               WHERE event_id = $1 AND competitor_id = $2 AND round_number = $3
               FOR UPDATE
             ),
             updated AS (
               UPDATE scores s
               SET score = 0
               FROM prior p
               WHERE s.id = p.id
               RETURNING s.id, s.event_id, s.competitor_id, s.judge_id,
                         s.round_number, p.old_score, s.score AS new_score
             )
             INSERT INTO score_audit_log
               (score_id, event_id, competitor_id, judge_id, round_number,
                action, old_score, new_score, actor_user_id, ip_address, user_agent, reason)
             SELECT id, event_id, competitor_id, judge_id, round_number,
                    'update', old_score, new_score,
                    $4, $5, $6, $7
             FROM updated`,
            [
              data.event_id, data.competitor_id, data.round_number,
              actorUserId || null,
              clientIp(socket),
              socket.handshake.headers["user-agent"] || null,
              auditReason,
            ],
          );
        } else if (action === "cap") {
          audited = await client.query(
            `WITH prior AS (
               SELECT id, score AS old_score
               FROM scores
               WHERE event_id = $1 AND competitor_id = $2 AND round_number = $3
               FOR UPDATE
             ),
             updated AS (
               UPDATE scores s
               SET score = LEAST(s.score, $4::numeric)
               FROM prior p
               WHERE s.id = p.id
               RETURNING s.id, s.event_id, s.competitor_id, s.judge_id,
                         s.round_number, p.old_score, s.score AS new_score
             )
             INSERT INTO score_audit_log
               (score_id, event_id, competitor_id, judge_id, round_number,
                action, old_score, new_score, actor_user_id, ip_address, user_agent, reason)
             SELECT id, event_id, competitor_id, judge_id, round_number,
                    'update', old_score, new_score,
                    $5, $6, $7, $8
             FROM updated`,
            [
              data.event_id, data.competitor_id, data.round_number, capValue,
              actorUserId || null,
              clientIp(socket),
              socket.handshake.headers["user-agent"] || null,
              auditReason,
            ],
          );
        } else if (action === "redive") {
          // Redive changes no score (the diver's new dive overwrites
          // the round via submit_score on the same UNIQUE key), but we
          // still record the referee action so the audit trail shows
          // it. No UPDATE → old_score == new_score == current score.
          //
          // The old panel's rows are marked 'redive' though, and each
          // judge's new score flips its row back to active. Records
          // only count a dive whose whole panel is active, so a dive
          // with one fresh score and six stale ones can't set one.
          await client.query(
            `UPDATE scores SET status = 'redive'
              WHERE event_id = $1 AND competitor_id = $2 AND round_number = $3`,
            [data.event_id, data.competitor_id, data.round_number],
          );
          audited = await client.query(
            `INSERT INTO score_audit_log
               (score_id, event_id, competitor_id, judge_id, round_number,
                action, old_score, new_score, actor_user_id, ip_address, user_agent, reason)
             SELECT s.id, s.event_id, s.competitor_id, s.judge_id, s.round_number,
                    'update', s.score, s.score,
                    $4, $5, $6, $7
             FROM scores s
             WHERE s.event_id = $1 AND s.competitor_id = $2 AND s.round_number = $3`,
            [
              data.event_id, data.competitor_id, data.round_number,
              actorUserId || null,
              clientIp(socket),
              socket.handshake.headers["user-agent"] || null,
              auditReason,
            ],
          );
        }
        // The audit rows above hang off the scores. A call made before
        // any judge has scored (the usual order under WA 8.4.7) would
        // leave no trace at all, so it gets one row of its own.
        if (!audited?.rowCount) {
          await insertScoreAudit(client, {
            scoreId: null, eventId: data.event_id, competitorId: data.competitor_id,
            judgeId: null, round: data.round_number, action: "update",
            actorId: actorUserId || null, ip: clientIp(socket),
            userAgent: socket.handshake.headers["user-agent"] || null,
            reason: auditReason,
          });
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        console.error("[Referee Action Failed]", err.message);
        socket.emit("referee_action_rejected", { reason: "server_error" });
        return REFEREE_FAILED;
      } finally {
        client.release();
      }
      // Same reasoning as submit_score: fail/cap/redive
      // changed (or could change) the standings; flush so the
      // next /api/scoreboard read rebuilds.
      scoreboardCache?.invalidate(data.event_id);
      // A Failed or capped dive that already set a record doesn't hold
      // it any more, and a redive's old total never counted. Replay its
      // books. Not awaited, same as submit_score's check.
      if (recomputeRecordKeys) {
        announceRecords({ pool,
          recomputeRecordKeys, io, scoreboardCache,
          eventId: data.event_id, competitorId: data.competitor_id, roundNumber: data.round_number,
        });
      }
      return { ok: true, capValue };
    }

    // What the room hears about a call: the dive it was on, and for a cap
    // the maximum actually applied. Built from the checked values, the
    // way score_received is, rather than echoing whatever else the
    // caller's object carried. The scoreboard, the Control Room and the
    // judge screens hold the awards they're showing to it.
    const refereeCallBody = (data, extra = {}) => ({
      event_id: data.event_id,
      competitor_id: data.competitor_id,
      round_number: data.round_number,
      ...extra,
    });

    on("referee_failed_dive", async (data, ack) => {
      if (!(await guardControl(socket, data, ack, "referee_action"))) return;
      const result = await applyRefereeAction("failed", data, socket.userId);
      if (!result.ok) {
        ackWith(ack, { ok: false, error: result.error });
        return;
      }
      await emitResult(io, pool, data.event_id, "referee_action_failed", refereeCallBody(data));
      await emitResult(io, pool, data.event_id, "score_corrected", {
        event_id: data.event_id,
        competitor_id: data.competitor_id,
        round_number: data.round_number,
        reason: "referee:failed",
      });
      ackWith(ack, { ok: true });
    });
    on("referee_cap_scores", async (data, ack) => {
      if (!(await guardControl(socket, data, ack, "referee_action"))) return;
      const result = await applyRefereeAction("cap", data, socket.userId);
      if (!result.ok) {
        ackWith(ack, { ok: false, error: result.error });
        return;
      }
      await emitResult(io, pool, data.event_id, "referee_action_cap", refereeCallBody(data, { cap_value: result.capValue }));
      await emitResult(io, pool, data.event_id, "score_corrected", {
        event_id: data.event_id,
        competitor_id: data.competitor_id,
        round_number: data.round_number,
        // The value actually applied. `data.cap_value || 2.0` read a cap
        // of 0 as 2.
        reason: `referee:cap(${result.capValue})`,
      });
      ackWith(ack, { ok: true });
    });
    on("referee_redive", async (data, ack) => {
      if (!(await guardControl(socket, data, ack, "referee_action"))) return;
      const result = await applyRefereeAction("redive", data, socket.userId);
      if (!result.ok) {
        ackWith(ack, { ok: false, error: result.error });
        return;
      }
      await emitResult(io, pool, data.event_id, "referee_action_redive", refereeCallBody(data));
      ackWith(ack, { ok: true });
    });

    // -----------------------------------------------------------
    // Hold / resume the meet
    // -----------------------------------------------------------
    on("meet_hold", async (data, ack) => {
      if (!(await guardControl(socket, data, ack, "meet_hold"))) return;
      await eventControl.run(data.event_id, async () => {
      meetHolds[data.event_id] = {
        reason: data.reason || null,
        since: Date.now(),
      };
      // Write-through to event_live_state.
      if (typeof persistMeetHold === "function") {
        await persistMeetHold(data.event_id, {
          reason: meetHolds[data.event_id].reason,
          since:  new Date(meetHolds[data.event_id].since),
        });
      }
      io.to(`event:${data.event_id}`).emit("meet_held",
        { event_id: data.event_id, ...meetHolds[data.event_id] });
      // Venue: flip on_hold=true so the bridge can flash a HOLD banner.
      emitVenue(data.event_id, "meet_hold");
      ackWith(ack, { ok: true });
      });
    });
    on("meet_resume", async (data, ack) => {
      if (!(await guardControl(socket, data, ack, "meet_resume"))) return;
      await eventControl.run(data.event_id, async () => {
      delete meetHolds[data.event_id];
      if (typeof persistClearMeetHold === "function") {
        await persistClearMeetHold(data.event_id);
      }
      io.to(`event:${data.event_id}`).emit("meet_resumed", { event_id: data.event_id });
      // The hold is gone by now, so this sends on_hold=false.
      emitVenue(data.event_id, "meet_resume");
      ackWith(ack, { ok: true });
      });
    });
    on("get_meet_hold", (data) => {
      if (!joinEvent(data?.event_id)) return;
      const state = meetHolds[data.event_id];
      if (state) socket.emit("meet_held", { event_id: data.event_id, ...state });
    });
  });
};
