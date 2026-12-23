// Reusable Web Push backend.
//
//   const push = require('./lib/push')({ pool, io });
//   await push.sendNotification([userId], {
//     category: 'referee_signoff',
//     title: 'Referee sign-off requested',
//     body: 'Approve dive order for 2024 CHN Winter Meet 3m',
//     data: { request_id, event_id, event_name },
//     action_url: '/control?signoff=...',
//     actions: [
//       { action: 'approve', title: 'Approve' },
//       { action: 'deny',    title: 'Deny'    },
//     ],
//     ttl_seconds: 300,
//   });
//
// Two delivery channels in parallel:
//   1. Web Push to every active subscription on the target user
//      (every browser/device they've registered).
//   2. Socket emit to the per-user room (`user:<id>`) so any
//      already-open SPA tab gets an in-app banner regardless of
//      push permission state.
//
// Both fall through to the `notifications` table, one audit trail
// per dispatched notification no matter which channel handled it.
//
// VAPID keys come from env (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY /
// VAPID_SUBJECT). When VAPID_PUBLIC_KEY is unset the push side just
// no-ops, but the socket side still fires so the SPA inbox stays
// functional. Keeps dev boxes runnable without needing real Web
// Push setup.

const webpush = require("web-push");
const { createNativePush } = require("./native-push");
const { noticeRedirects } = require("./juniors");
const { renderNotice } = require("./service-copy");
const { fitNotice } = require("./notices");

module.exports = function createPushEngine({ pool, io }) {
  if (!pool) throw new Error("createPushEngine requires { pool, io }");

  const VAPID_PUBLIC_KEY  = process.env.VAPID_PUBLIC_KEY  || "";
  const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || "";
  const VAPID_SUBJECT     = process.env.VAPID_SUBJECT     || "mailto:ops@example.com";

  const pushEnabled = !!(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);
  if (pushEnabled) {
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  } else {
    console.warn("[push] VAPID keys not configured — push notifications disabled. " +
                 "Run `node scripts/generate-vapid-keys.js` and add the output to .env.");
  }

  const native = createNativePush({ pool });

  // ---------- Subscription management -----------------------------

  // Upsert a browser subscription. Same browser re-subscribing (say
  // after permission got revoked then regranted) hits the endpoint
  // UNIQUE and updates the existing row instead of creating a dupe.
  async function addSubscription(userId, sub, userAgent) {
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      const err = new Error("subscription missing endpoint / keys");
      err.status = 400;
      throw err;
    }
    const r = await pool.query(
      `INSERT INTO push_subscriptions
         (user_id, endpoint, p256dh_key, auth_key, user_agent)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint) DO UPDATE
         SET user_id    = EXCLUDED.user_id,
             p256dh_key = EXCLUDED.p256dh_key,
             auth_key   = EXCLUDED.auth_key,
             user_agent = EXCLUDED.user_agent,
             revoked_at = NULL,
             last_used_at = now()
       RETURNING id`,
      [userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, userAgent || null],
    );
    return r.rows[0];
  }

  // Soft-delete so audit pointers stay stable for any prior
  // notifications that referenced this subscription.
  async function removeSubscription(userId, endpoint) {
    await pool.query(
      `UPDATE push_subscriptions
       SET revoked_at = now()
       WHERE user_id = $1 AND endpoint = $2 AND revoked_at IS NULL`,
      [userId, endpoint],
    );
  }

  // ---------- Dispatch --------------------------------------------

  // Fan-out to push + socket, recording one notification row per
  // user. Returns { notification_ids, dispatched: { push, socket },
  // failed }. Never throws on a single sub failure, those land on
  // the row's failure_reason and the rest just keep going.
  //
  // A diver under 13 can't sign in to read theirs (lib/juniors.js), so
  // anything addressed to one goes to their approved parents instead,
  // with the child's name on the front. Every sender gets that for free
  // by coming through here; dispatch() below is the plain fan-out.
  async function sendNotification(userIds, payload) {
    let redirects = new Map();
    try {
      redirects = await noticeRedirects(pool, userIds);
    } catch (err) {
      // Don't lose the notification over the lookup. Worst case it lands
      // in a junior's inbox nobody reads, the way it always used to.
      console.error("[push] junior lookup failed", err.message);
    }
    if (!redirects.size) return dispatch(userIds, payload);

    const direct = (userIds || []).filter((id) => !redirects.has(id));
    const total = await dispatch(direct, payload);
    for (const [juniorId, { name, guardianIds }] of redirects) {
      if (!guardianIds.length) continue;
      const url = payload.action_url || "";
      const r = await dispatch(guardianIds, {
        ...payload,
        // Approve / Deny style actions are the diver's own business.
        actions: null,
        data: { ...(payload.data || {}), for_junior: { id: juniorId, name } },
        // The scoreboard and meet pages open for anyone; a diver-only
        // page (Dive Sheets, meet day) would bounce a parent, so those
        // land on the juniors page.
        action_url: /^\/(scoreboard|meet\/)/.test(url) ? url : "/juniors",
      });
      total.notification_ids.push(...r.notification_ids);
      total.dispatched.push += r.dispatched.push;
      total.dispatched.socket += r.dispatched.socket;
      total.dispatched.native += r.dispatched.native;
      total.failed += r.failed;
      total.native_failed = (total.native_failed || 0) + (r.native_failed || 0);
    }
    return total;
  }

  async function dispatch(userIds, payload) {
    if (!Array.isArray(userIds) || !userIds.length) {
      return { notification_ids: [], dispatched: { push: 0, socket: 0, native: 0 }, failed: 0 };
    }
    const {
      category,
      title: sourceTitle,
      body: sourceBody = null,
      data = {},
      action_url = null,
      actions = null,
      ttl_seconds = null,
    } = payload || {};
    if (!category || !sourceTitle) {
      throw new Error("sendNotification requires { category, title }");
    }
    const expiresAt = ttl_seconds
      ? new Date(Date.now() + ttl_seconds * 1000)
      : null;

    // Embed actions in the data jsonb so the service worker can
    // hand them to showNotification(). Keeps the schema generic,
    // so different categories can carry different action sets
    // without any schema gymnastics.
    const recipients = await pool.query("SELECT id, locale FROM users WHERE id = ANY($1::uuid[])", [userIds]);
    const locales = new Map(recipients.rows.map(u => [u.id, u.locale]));

    const notificationIds = [];
    let pushDispatched = 0;
    let socketDispatched = 0;
    let nativeDispatched = 0;
    let nativeFailed = 0;
    let failed = 0;

    // Web Push sends get collected during the per-user pass below
    // and dispatched afterwards as one flattened (notification,
    // subscription) work list with bounded concurrency. The old
    // shape awaited every send serially, N users times M devices
    // of sequential push-service round-trips, which turned an
    // org-wide announcement to a few hundred users into minutes
    // of wall-clock time. Each job carries its own try/catch (same
    // per-subscription failure handling as before: 404/410 soft-
    // delete, last_used_at touch, error log) so one dead endpoint
    // still can't take down any other send.
    const pushJobs = [];      // async thunks, one per (notification, subscription)
    const pushOutcomes = [];  // per-notification accounting for the status pass

    for (const uid of userIds) {
      const locale = locales.get(uid);
      const translated = renderNotice(sourceTitle, locale);
      const { title, body } = fitNotice(data.for_junior ? data.for_junior.name + ": " + translated : translated,
        renderNotice(sourceBody, locale));
      const fullData = { ...data };
      if (actions) fullData.actions = actions.map(action => ({ ...action, title: renderNotice(action.title, locale) }));
      // Insert the pending row first, just in case delivery fails
      // completely, so theres still an audit trail to retry from later.
      const ins = await pool.query(
        `WITH target_user AS (
           SELECT id
             FROM users
            WHERE id = $1
            FOR KEY SHARE
         )
         INSERT INTO notifications
           (user_id, category, title, body, data, action_url, expires_at)
         SELECT id, $2, $3, $4, $5::jsonb, $6, $7
           FROM target_user
         RETURNING id`,
        [uid, category, title, body, JSON.stringify(fullData), action_url, expiresAt],
      );
      if (!ins.rowCount) continue;
      const notificationId = ins.rows[0].id;
      notificationIds.push(notificationId);

      // ---- Channel 1: in-app socket emit -------------------------
      // Open SPA tabs catch this regardless of push permission, so
      // it's the most reliable channel for an active session.
      try {
        if (io) {
          io.to(`user:${uid}`).emit("notification", {
            id: notificationId,
            category, title, body,
            data: fullData,
            action_url,
            expires_at: expiresAt ? expiresAt.toISOString() : null,
            created_at: new Date().toISOString(),
          });
          socketDispatched++;
        }
      } catch (err) {
        console.error("[push] socket emit failed", err.message);
      }

      // Queue native work alongside browser jobs: a provider outage cannot
      // delay socket fan-out to the remaining recipients.
      pushJobs.push(async () => {
        try {
          const result = await native.deliver(uid, { id: notificationId, ttl_seconds });
          nativeDispatched += result.accepted;
          nativeFailed += result.failed;
        } catch { nativeFailed++; }
      });

      // ---- Channel 2: Web Push -----------------------------------
      // Delivery completion must not undo a fast acknowledgement or a
      // retired sign-off. The socket has already emitted, and provider/DB
      // work can finish after either terminal state is committed.
      if (!pushEnabled) {
        // No VAPID configured, so mark sent (socket counts as
        // delivered for an active session) and move on.
        await pool.query(
          `UPDATE notifications SET status = 'sent', sent_at = now()
           WHERE id = $1 AND status NOT IN ('acknowledged', 'expired')`,
          [notificationId],
        );
        continue;
      }

      const subs = await pool.query(
        `SELECT id, endpoint, p256dh_key, auth_key
         FROM push_subscriptions
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [uid],
      );

      if (!subs.rows.length) {
        // No registered devices, so it's socket-only delivery. Mark
        // sent so the row stays auditable, the SPA inbox will
        // surface it next time the user signs in.
        await pool.query(
          `UPDATE notifications SET status = 'sent', sent_at = now()
           WHERE id = $1 AND status NOT IN ('acknowledged', 'expired')`,
          [notificationId],
        );
        continue;
      }

      // Body the SW will receive. Keep it small, Web Push has a
      // 4 KB payload limit on most push services.
      const wpPayload = JSON.stringify({
        id: notificationId,
        category, title, body,
        data: fullData,
        action_url,
      });

      const opts = {};
      if (ttl_seconds != null) opts.TTL = ttl_seconds;

      const outcome = { notificationId, anySent: false };
      pushOutcomes.push(outcome);
      for (const s of subs.rows) {
        pushJobs.push(async () => {
          try {
            await webpush.sendNotification(
              { endpoint: s.endpoint, keys: { p256dh: s.p256dh_key, auth: s.auth_key } },
              wpPayload,
              opts,
            );
            outcome.anySent = true;
            pushDispatched++;
            // Track activity so a future "unused for 90 days" sweep
            // can clean up dead subscriptions.
            pool.query(
              `UPDATE push_subscriptions SET last_used_at = now() WHERE id = $1`,
              [s.id],
            ).catch(() => {});
          } catch (err) {
            // 404 / 410 from a push service means the subscription
            // is permanently gone (uninstalled extension, revoked
            // permission). Soft-delete so we don't keep retrying.
            if (err.statusCode === 404 || err.statusCode === 410) {
              pool.query(
                `UPDATE push_subscriptions SET revoked_at = now() WHERE id = $1`,
                [s.id],
              ).catch(() => {});
            }
            console.error("[push] sendNotification fail",
                          s.endpoint.slice(0, 60), err.statusCode || err.message);
          }
        });
      }
    }

    // Drain the flattened send list, ~10 in flight at once. Ten
    // keeps a 500-user announcement down to seconds instead of
    // minutes without hammering any single push service. The jobs
    // never throw (each wraps its own try/catch), allSettled is
    // just belt-and-braces so a bug in one worker can't strand
    // the rest.
    if (pushJobs.length) {
      const PUSH_CONCURRENCY = 10;
      let next = 0;
      const worker = async () => {
        while (next < pushJobs.length) {
          const job = pushJobs[next++];
          await job();
        }
      };
      await Promise.allSettled(
        Array.from({ length: Math.min(PUSH_CONCURRENCY, pushJobs.length) }, worker),
      );
    }

    // Per-notification status roll-up, same semantics as before:
    // 'sent' when at least one device took the payload, 'failed'
    // when every subscription errored out.
    for (const o of pushOutcomes) {
      if (o.anySent) {
        await pool.query(
          `UPDATE notifications SET status = 'sent', sent_at = now()
           WHERE id = $1 AND status NOT IN ('acknowledged', 'expired')`,
          [o.notificationId],
        );
      } else {
        failed++;
        await pool.query(
          `UPDATE notifications
           SET status = 'failed', failure_reason = 'all subscriptions failed'
           WHERE id = $1 AND status NOT IN ('acknowledged', 'expired')`,
          [o.notificationId],
        );
      }
    }

    return {
      notification_ids: notificationIds,
      dispatched: { push: pushDispatched, socket: socketDispatched, native: nativeDispatched },
      failed,
      native_failed: nativeFailed,
    };
  }

  // ---------- Acknowledgement -------------------------------------

  // Marks a notification as seen/actioned. Idempotent, repeating
  // the call after the row's already acknowledged is just a no-op.
  // Returns true when the row was found and owned by the caller.
  // An expired row stays expired. A sign-off notification is retired the
  // moment its request closes (routes/control-room-signoff.js), and the
  // phone acks it right after answering; flipping it to 'acknowledged'
  // put it back in listForUser, where a /control?signoff_request= link
  // found it and drew Approve / Deny again for a request already answered.
  async function acknowledgeNotification(notificationId, userId) {
    const r = await pool.query(
      `UPDATE notifications
       SET status = CASE WHEN status = 'expired' THEN status ELSE 'acknowledged' END,
           acknowledged_at = COALESCE(acknowledged_at, now())
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [notificationId, userId],
    );
    return r.rowCount > 0;
  }

  // Sweep pending/sent rows past their expiry to 'expired'. Called
  // periodically; cheap thanks to the partial index on
  // (status, expires_at). Returns rowCount.
  async function expireOld() {
    const r = await pool.query(
      `UPDATE notifications
       SET status = 'expired'
       WHERE status IN ('pending','sent')
         AND expires_at IS NOT NULL
         AND expires_at < now()`,
    );
    return r.rowCount;
  }

  // ---------- SPA inbox -------------------------------------------

  // Pull recent notifications for the signed-in user. Used by the
  // SPA's "what did I miss" inbox banner on login. Excludes expired
  // rows, no point showing a sign-off request from yesterday. Rows past
  // their expires_at count as expired too: expireOld only gets to them on
  // its five-minute sweep, and in between a reload put a sign-off banner
  // back up for a request that had already run out.
  //
  // beforeId is the "load more" cursor: rows older than that
  // notification. It used to be `id > cursor`, but ids are random uuids,
  // so that picked an arbitrary subset. Keyset on (created_at, id), the
  // same order the list is sorted in, so pages neither skip nor repeat.
  // A cursor that isn't one of the caller's own rows gives nothing.
  async function listForUser(userId, { limit = 20, beforeId = null } = {}) {
    const params = [userId, limit];
    let where = `user_id = $1 AND status <> 'expired' AND (expires_at IS NULL OR expires_at > now())`;
    if (beforeId) {
      params.push(beforeId);
      where += ` AND (created_at, id) < (SELECT c.created_at, c.id FROM notifications c
                                          WHERE c.id = $${params.length} AND c.user_id = $1)`;
    }
    const r = await pool.query(
      `SELECT id, category, title, body, data, action_url,
              status, created_at, sent_at, acknowledged_at, expires_at
       FROM notifications
       WHERE ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $2`,
      params,
    );
    return r.rows;
  }

  // Convenience: broadcast a non-notification event to the
  // existing `event:<id>` room so feature handlers don't have to
  // import the io instance separately. Used by the referee
  // sign-off respond handler to flip the manager's modal out of
  // "waiting" without spawning another notifications row.
  //
  // `users` adds those people's own rooms. The sign-off answer needs
  // it: the Control Room only joins an event's room once the event is
  // Live, and sign-off happens before that, so the event room alone
  // never reached the laptop that asked. One emit over all the rooms,
  // so a socket sitting in more than one still hears it once.
  function emitEvent(eventId, name, payload, { users = [] } = {}) {
    if (!io || !eventId || !name) return;
    const rooms = [`event:${eventId}`, ...users.filter(Boolean).map((u) => `user:${u}`)];
    io.to(rooms).emit(name, payload);
  }

  return {
    native,
    pushEnabled,
    vapidPublicKey: () => VAPID_PUBLIC_KEY,
    addSubscription,
    removeSubscription,
    sendNotification,
    acknowledgeNotification,
    expireOld,
    listForUser,
    emitEvent,
    // Expose io for any feature that needs more direct access
    // (the referee sign-off respond handler peeks at this).
    io,
  };
};
