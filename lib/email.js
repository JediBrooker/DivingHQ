const { renderNotice, noticeText, serviceText } = require('./service-copy.js');
// Email helpers: every send-* function the app dispatches lives
// here. Factory pattern so the test suite can swap the pool or
// disable the mailer without monkey-patching globals.
//
//   const email = require("./lib/email")({ pool });
//   email.sendWelcomeEmail(userId);
//
// All helpers are best-effort: they swallow their own errors and
// log to console so a slow or down mail API can't take down the request
// path. Callers should never `await` them in critical sections.
//
// `mailer` is null when the Cloudflare Email Sending vars aren't
// set, every helper then no-ops silently. This is the documented
// dev-mode behaviour (registration works without email, you just
// don't get a welcome email or password-reset link).
//
// hashFingerprint() is exported from here as well. Password-reset links
// carry it to prove single use without a nonce table: server.js hands it
// to routes/auth.js (forgot / reset password) and routes/users.js (the
// admin's reset button), and the token itself comes from lib/auth-links.js.

const crypto = require("node:crypto");
const { serverT, SUPPORTED } = require("./server-i18n");
const { reviewersFor } = require("./role-requests");
const { supportEmail, supportContact } = require("./support");
const { lookedAfterSql } = require("./juniors");

module.exports = function createEmail({ pool }) {
  if (!pool) throw new Error("createEmail requires { pool }");

  // Build a translator scoped to a single email send. Callers can
  // pass `{ req }` (preferred, gives full req.user.locale +
  // Accept-Language resolution) OR `{ locale }` (for fanout
  // emails where there's no request, e.g. notification routes
  // running off the user's stored users.locale). When neither is
  // supplied we synthesise an "empty req" so we land on 'en'.
  function tForSend(opts) {
    if (opts && opts.req) return serverT(opts.req);
    if (opts && typeof opts.locale === "string" && SUPPORTED.includes(opts.locale)) {
      return serverT({ user: { locale: opts.locale } });
    }
    return serverT({});      // default English
  }
  const APP_NAME = "DivingHQ";

  // Cloudflare Email Sending REST adapter. Exposes a drop-in
  // `sendMail()` with the same shape the send-* helpers below
  // expect, so every call site is unchanged. Stays null when the
  // CF_* vars are unset, which preserves the documented
  // silent-no-op dev-mode behaviour.
  //
  // Every message carries a Reply-To of SUPPORT_EMAIL (lib/support.js).
  // EMAIL_FROM is normally a no-reply sender, and a few emails (claim
  // decisions, org suspensions) invite people to reply, so before this a
  // reply bounced or vanished. The REST API spells the field `reply_to`,
  // snake_case, unlike the Workers binding's replyTo.
  const CF_ACCOUNT_ID = process.env.CF_ACCOUNT_ID;
  const CF_EMAIL_TOKEN = process.env.CF_EMAIL_TOKEN;

  const mailer = (CF_ACCOUNT_ID && CF_EMAIL_TOKEN)
    ? {
        async sendMail({ from, to, subject, text, html, replyTo, locale }) {
          subject = renderNotice(subject, locale);
          text = renderNotice(text, locale);
          const body = { from, to, subject, text, reply_to: replyTo || supportEmail() };
          if (html) body.html = html;
          const res = await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/email/sending/send`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${CF_EMAIL_TOKEN}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(body),
            },
          );
          if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Cloudflare Email Sending failed (${res.status}): ${errText}`);
          }
          return res.json();
        },
      }
    : null;

  const fromAddress = () => process.env.EMAIL_FROM;
  const baseUrl    = () => process.env.APP_BASE_URL || "";

  // Short, deterministic fingerprint of a bcrypt hash. Used as a
  // "single-use" guard for password-reset JWTs: when the user's
  // password column changes, this fingerprint changes too, which
  // invalidates any in-flight reset token without needing a
  // nonce-tracking table.
  function hashFingerprint(bcryptHash) {
    return crypto.createHash("sha256").update(bcryptHash || "").digest("hex").slice(0, 16);
  }

  async function sendRoleDecisionEmail(userId, decision, role) {
    if (!mailer) return;
    try {
      const u = await pool.query("SELECT email, full_name, locale FROM users WHERE id = $1", [userId]);
      const user = u.rows[0];
      if (!user?.email) return;
      const subject = decision === "approved"
        ? noticeText('Your {0} role has been approved', role)
        : noticeText('Your {0} role request was not approved', role);
      const text = decision === "approved"
        ? noticeText('Hi {0},\n\nYour request for the "{1}" role has been approved. You can now sign in and access the {2} area.\n\nDivingHQ', user.full_name, role, role)
        : noticeText('Hi {0},\n\nYour request for the "{1}" role was not approved. If you have questions, ask your club or federation admin.\n\nDivingHQ', user.full_name, role);
      await mailer.sendMail({ from: fromAddress(), to: user.email, locale: user.locale, subject, text });
    } catch (err) {
      console.error("[Email Error]", err.message);
    }
  }

  // "We received a password-reset request" email. Includes a
  // 30-min link that hits POST /api/auth/reset-password.
  //
  // FYI `opts` is optional: { req } (preferred) or { locale }. When
  // neither is supplied we fall back to user.locale (when the
  // caller queried it onto the user row) and then to English.
  async function sendPasswordResetEmail(user, token, opts) {
    if (!mailer || !user?.email) return;
    const locale = opts?.locale || user?.locale;
    const t = tForSend(opts?.req ? opts : { locale });
    const link = `${baseUrl()}/reset-password?token=${encodeURIComponent(token)}`;
    try {
      await mailer.sendMail({
        from: fromAddress(),
        to: user.email, locale: user.locale,
        subject: t("emails.password_reset.subject", { app_name: APP_NAME }),
        text: [
          t("emails.password_reset.greeting", { name: user.full_name }),
          "",
          t("emails.password_reset.body", { app_name: APP_NAME }),
          "",
          link,
          "",
          t("emails.password_reset.footer"),
          "",
          APP_NAME,
        ].join("\n"),
      });
    } catch (err) {
      console.error("[Reset Email Error]", err.message);
    }
  }

  // "Click here to verify your email", sent on every new
  // registration. The link carries a 24-hour JWT scoped to the user;
  // /api/auth/verify-email stamps users.email_verified_at, which
  // gates login (Migration 021).
  //
  // `opts` is optional: { req } (preferred) or { locale }. When
  // neither is supplied we fall back to users.locale and then 'en'.
  async function sendVerifyEmailEmail(userId, token, opts) {
    if (!mailer) return;
    try {
      const u = await pool.query(
        "SELECT email, full_name, locale FROM users WHERE id = $1",
        [userId],
      );
      const user = u.rows[0];
      if (!user?.email) return;
      const locale = opts?.locale || user?.locale;
      const t = tForSend(opts?.req ? opts : { locale });
      const link = `${baseUrl()}/verify-email?token=${encodeURIComponent(token)}`;
      // full_name is sanitised at registration but render via
      // String() defensively in case any caller passes a non-string.
      await mailer.sendMail({
        from: fromAddress(),
        to: user.email, locale: user.locale,
        subject: t("emails.email_verify.subject", { app_name: APP_NAME }),
        text: [
          t("emails.email_verify.greeting", {
            app_name: APP_NAME,
            name: String(user.full_name || "there"),
          }),
          "",
          t("emails.email_verify.body"),
          "",
          link,
          "",
          t("emails.email_verify.footer", { app_name: APP_NAME }),
          "",
          APP_NAME,
        ].join("\n"),
      });
    } catch (err) {
      console.error("[Verify Email Error]", err.message);
    }
  }

  // "Confirm your new email address", sent to the NEW address
  // when a signed-in user requests an email change. The link
  // carries a 30-min DB-backed token (Migration 044). The user
  // must click from the NEW inbox; that proves they actually
  // control it before we swap users.email over.
  //
  // We pull full_name from the user row but deliberately don't
  // mention the OLD email, that keeps account-linking signal out
  // of any inbox the new address might be forwarded to.
  async function sendEmailChangeVerify(userId, newEmail, token, opts) {
    if (!mailer || !newEmail || !token) return;
    try {
      const u = await pool.query(
        "SELECT full_name, locale FROM users WHERE id = $1",
        [userId],
      );
      const fullName = u.rows[0]?.full_name || "there";
      const locale = opts?.locale || u.rows[0]?.locale;
      const t = tForSend(opts?.req ? opts : { locale });
      const link = `${baseUrl()}/confirm-email-change?token=${encodeURIComponent(token)}`;
      await mailer.sendMail({
        from: fromAddress(),
        to: newEmail,
        subject: t("emails.email_change.subject", { app_name: APP_NAME }),
        text: [
          t("emails.email_change.greeting", { name: String(fullName) }),
          "",
          t("emails.email_change.body", { app_name: APP_NAME }),
          "",
          link,
          "",
          t("emails.email_change.footer"),
          "",
          APP_NAME,
        ].join("\n"),
      });
    } catch (err) {
      console.error("[Email Change Verify Error]", err.message);
    }
  }

  // "Your DivingHQ email was changed" hygiene email. Fires
  // to the OLD address after a successful swap so the original
  // owner finds out immediately if a hijacker rotated their
  // email out from under them. Mirrors sendPasswordChangedEmail.
  async function sendEmailChangedNotice(userId, oldEmail, newEmail) {
    if (!mailer || !oldEmail) return;
    try {
      const u = await pool.query(
        "SELECT full_name FROM users WHERE id = $1",
        [userId],
      );
      const fullName = u.rows[0]?.full_name || "there";
      // Mask the new email in the notice: show only the local-part
      // first char + the domain. Enough for "yes that's the address
      // I just confirmed" without making this email a useful
      // account-linking signal in a compromised inbox.
      const masked = (() => {
        const at = String(newEmail).indexOf("@");
        if (at <= 1) return "***";
        const local = String(newEmail).slice(0, at);
        const domain = String(newEmail).slice(at);
        return local[0] + "***" + domain;
      })();
      await mailer.sendMail({
        from: fromAddress(),
        to: oldEmail,
        subject: noticeText('Your DivingHQ email address was changed'),
        text: noticeText('Hi {0},\n\nThis is a confirmation that the email address on your DivingHQ account was just changed to {1}. You\'ve also been signed out of every other device for safety.\n\nIf you didn\'t make this change, someone else may have taken over your account. Reply to this email, or write to {2}, straight away and we\'ll lock it.\n\nDivingHQ', String(fullName), masked, supportContact()),
      });
    } catch (err) {
      console.error("[Email Changed Notice Error]", err.message);
    }
  }

  // "Your password was just changed" hygiene email. Fires after
  // any successful password change (self-service or via reset).
  async function sendPasswordChangedEmail(userId) {
    if (!mailer) return;
    try {
      const u = await pool.query(
        "SELECT email, full_name, locale FROM users WHERE id = $1",
        [userId],
      );
      const user = u.rows[0];
      if (!user?.email) return;
      await mailer.sendMail({
        from: fromAddress(),
        to: user.email, locale: user.locale,
        subject: noticeText('Your DivingHQ password was changed'),
        text: noticeText('Hi {0},\n\nThis is a confirmation that your password was just changed. If you didn\'t do this, reset your password straight away and tell {1} (replying to this email works too).\n\nDivingHQ', user.full_name, supportContact()),
      });
    } catch (err) {
      console.error("[Hygiene Email Error]", err.message);
    }
  }

  // "Welcome to DivingHQ" email. Fires once on registration.
  async function sendWelcomeEmail(userId) {
    if (!mailer) return;
    try {
      // is_club_admin: only a club founder in a country with no federation
      // yet is its admin from the start (routes/auth.js). Under a federation
      // the federation appoints club admins, so telling every founder
      // "you're its admin already" was wrong there.
      // pending_club_name: a club they started that's waiting on the
      // federation (migration 096). The same click that sends this puts it
      // in front of the federation, so it's worth saying so.
      const u = await pool.query(
        `SELECT u.email, u.full_name, u.locale, o.name AS org_name,
                EXISTS (SELECT 1 FROM club_admins ca WHERE ca.user_id = u.id) AS is_club_admin,
                (SELECT c.name FROM clubs c
                  WHERE c.created_by = u.id AND c.status = 'pending'
                  ORDER BY c.created_at DESC LIMIT 1) AS pending_club_name
         FROM users u JOIN organisations o ON o.id = u.org_id
         WHERE u.id = $1`,
        [userId],
      );
      const user = u.rows[0];
      if (!user?.email) return;
      const base = baseUrl();
      const clubAdminNote = user.is_club_admin
        ? noticeText('You started a club, so you\'re its admin already: create a meet, add your divers and share the sign-up link with your members from the My club page.\n\n')
        : user.pending_club_name
          ? noticeText('You started {0}. {1} approves new clubs on DivingHQ, so it\'s with them now, and we\'ll email you when they decide.\n\n', user.pending_club_name, user.org_name)
          : "";
      await mailer.sendMail({
        from: fromAddress(),
        to: user.email, locale: user.locale,
        subject: noticeText('Welcome to DivingHQ, {0}', user.full_name),
        text: noticeText('Hi {0},\n\nYour email is verified and your DivingHQ account is ready. Sign in at {1} with your username and password.\n\nIf you asked for a role (diver, judge and so on), an admin at your club or organisation reviews it, and we\'ll email you when they do. Until then you can follow meets, watch live scoring and look up results.\n\n{2}DivingHQ', user.full_name, base ? base + "/login" : noticeText('your DivingHQ site'), clubAdminNote),
      });
    } catch (err) {
      console.error("[Welcome Email Error]", err.message);
    }
  }

  // "A new role request landed" email to whoever reviews it (see
  // lib/role-requests.js). Helps them act promptly without polling.
  async function sendNewRoleRequestEmail(userId, orgId, role, note) {
    if (!mailer) return;
    try {
      const userRes = await pool.query(
        "SELECT full_name FROM users WHERE id = $1",
        [userId],
      );
      const requester = userRes.rows[0];
      if (!requester) return;

      // Org admins under a federation; the requester's club admins in a
      // country the clubs started; the sysadmin when neither exists.
      const { via, recipients } = await reviewersFor(pool, userId, orgId, role);
      if (!recipients.length) return;
      const where = via === "club"
        ? noticeText('on your club page: {0}/club', baseUrl())
        : via === "region"
          ? noticeText('on your region page: {0}/region', baseUrl())
          : noticeText('in the User Manager: {0}/users', baseUrl());

      const subject = noticeText('New {0} role request from {1}', role, requester.full_name);
      const text = noticeText('{0} requested the "{1}" role.{2}\n\nReview pending requests {3}\n\nDivingHQ', requester.full_name, role, note ? noticeText('\n\nNote: {0}', note) : "", where);

      await Promise.all(
        recipients.map((admin) =>
          mailer.sendMail({ from: fromAddress(), to: admin.email, locale: admin.locale, subject, text }),
        ),
      );
    } catch (err) {
      console.error("[Role Request Notify Error]", err.message);
    }
  }

  // The email half of lib/notices.js: the same notice people get in-app,
  // so an admin who never opens the app still hears about it. `body` is the full message
  // and `path` is the page they act on, linked at the bottom. `cta` is the
  // words in front of that link.
  async function sendNoticeEmail(userIds, { subject, body, path = "/dashboard", cta = noticeText('Open it on DivingHQ') }) {
    if (!mailer || !Array.isArray(userIds) || !userIds.length) return;
    try {
      const r = await pool.query(
        `SELECT email, full_name, locale FROM users
          WHERE id = ANY($1::uuid[]) AND email IS NOT NULL AND deleted_at IS NULL`,
        [userIds],
      );
      const where = String(path || "/");
      const link = `${baseUrl()}${where.startsWith("/") ? where : `/${where}`}`;
      await Promise.all(r.rows.map((u) => mailer.sendMail({
        from: fromAddress(),
        to: u.email, locale: u.locale,
        subject,
        text: noticeText('Hi {0},\n\n{1}\n\n{2}: {3}\n\nDivingHQ', u.full_name, body, cta, link),
      })));
    } catch (err) {
      console.error("[Notice Email Error]", err.message);
    }
  }

  // Claims (lib/claims.js, migration 089). A club admin who never opens
  // the app still hears that their country or state is being claimed and
  // has a vote. Every one ends with the link to /claims where they act.
  function sendClaimEmail(userIds, { subject, body }) {
    return sendNoticeEmail(userIds, { subject, body, path: "/claims", cta: noticeText('See the claim on DivingHQ') });
  }

  // "A new federation registered" email to every system admin.
  // Mirrors sendNewRoleRequestEmail: role requests page an org's
  // own admins, this pages the platform's sysadmins, since a
  // pending org has no org_admin of its own yet to notify.
  async function sendNewOrgRequestEmail(orgName) {
    if (!mailer) return;
    try {
      const adminRes = await pool.query(
        `SELECT email, full_name, locale FROM users
         WHERE is_system_admin = true AND email IS NOT NULL`,
      );
      if (!adminRes.rows.length) return;

      const subject = noticeText('New federation awaiting approval: {0}', orgName);
      const text = noticeText('{0} just registered and is awaiting approval.\n\nReview pending federations in the User Manager: {1}/users\n\nDivingHQ', orgName, baseUrl());

      await Promise.all(
        adminRes.rows.map((admin) =>
          mailer.sendMail({ from: fromAddress(), to: admin.email, locale: admin.locale, subject, text }),
        ),
      );
    } catch (err) {
      console.error("[Org Request Notify Error]", err.message);
    }
  }

  // "Your federation was approved / suspended" email to every
  // org_admin of the affected org. Mirrors sendRoleDecisionEmail —
  // that flow already tells a role requester the outcome, this
  // closes the same gap on the org-approval side, where a founding
  // admin previously had no way to know their registration was
  // reviewed.
  async function sendOrgDecisionEmail(orgId, status) {
    if (!mailer) return;
    try {
      const orgRes = await pool.query(
        "SELECT name FROM organisations WHERE id = $1",
        [orgId],
      );
      const orgName = orgRes.rows[0]?.name;
      if (!orgName) return;

      const adminRes = await pool.query(
        `SELECT DISTINCT u.email, u.full_name, u.locale
         FROM user_org_roles r
         JOIN users u ON u.id = r.user_id AND u.org_id = r.org_id
         WHERE r.org_id = $1 AND r.role = 'org_admin' AND u.email IS NOT NULL`,
        [orgId],
      );
      if (!adminRes.rows.length) return;

      const subject = status === "active"
        ? noticeText('{0} has been approved', orgName)
        : noticeText('{0} has been suspended', orgName);
      const text = status === "active"
        ? noticeText('Good news — {0} has been approved by a DivingHQ system admin. Sign in to start setting up meets: {1}\n\nDivingHQ', orgName, baseUrl())
        : noticeText('{0}\'s access to DivingHQ has been suspended by a system admin. If you think this is a mistake, reply to this email or contact {1}.\n\nDivingHQ', orgName, supportContact());

      await Promise.all(
        adminRes.rows.map((admin) =>
          mailer.sendMail({ from: fromAddress(), to: admin.email, locale: admin.locale, subject, text }),
        ),
      );
    } catch (err) {
      console.error("[Org Decision Notify Error]", err.message);
    }
  }

  // Mail every diver with a dive list in the event (synchro partners
  // too, they're on the list via partner_id). The live and results
  // emails both go to this audience. render(user, link) gives the
  // subject and text; logLabel is what ops grep for when it fails.
  // competingOnly leaves out withdrawn entries and non-competing
  // reserves, the same people the live push leaves out
  // (routes/events notifyEventLive): "good luck, check in for your
  // turn" is wrong for someone who isn't diving.
  //
  // A junior (lib/juniors.js) can't read email of their own, so their
  // parents get it instead, with the child named (for_child).
  async function sendEventAudienceEmails(event, render, logLabel, { competingOnly = false } = {}) {
    if (!mailer || !event) return;
    try {
      const audience = await pool.query(
        `SELECT DISTINCT u.email, u.full_name, u.locale, NULL::text AS for_child
         FROM competitor_dive_lists cdl
         JOIN users u ON u.id IN (cdl.competitor_id, cdl.partner_id)
         WHERE cdl.event_id = $1 AND u.email IS NOT NULL
           AND (NOT $2::boolean OR (cdl.withdrawn_at IS NULL AND cdl.is_reserve = FALSE))
         UNION
         SELECT DISTINCT gu.email, gu.full_name, gu.locale, d.full_name AS for_child
         FROM competitor_dive_lists cdl
         JOIN users d                 ON d.id IN (cdl.competitor_id, cdl.partner_id)
         LEFT JOIN junior_profiles jp ON jp.user_id = d.id
         JOIN guardians g             ON g.dependent_user_id = d.id AND g.status = 'approved'
         JOIN users gu                ON gu.id = g.guardian_user_id AND gu.email IS NOT NULL
                                     AND gu.deleted_at IS NULL AND gu.suspended_at IS NULL
         WHERE cdl.event_id = $1 AND ${lookedAfterSql("d", "jp")}
           AND (NOT $2::boolean OR (cdl.withdrawn_at IS NULL AND cdl.is_reserve = FALSE))`,
        [event.id, competingOnly],
      );
      const link = `${baseUrl()}/scoreboard/${event.id}`;
      await Promise.all(
        audience.rows.map((u) =>
          mailer.sendMail({ from: fromAddress(), to: u.email, locale: u.locale, ...render(u, link) }),
        ),
      );
    } catch (err) {
      console.error(logLabel, err.message);
    }
  }

  // "The meet you registered for just went live" email.
  function sendEventStartedEmails(event) {
    return sendEventAudienceEmails(event, (u, link) => (u.for_child ? {
      subject: noticeText('{0} is live ({1})', event.name, u.for_child),
      text: noticeText('Hi {0},\n\n"{1}", which {2} is diving in, has just started. Follow it on the live scoreboard:\n\n{3}\n\nDivingHQ', u.full_name, event.name, u.for_child, link),
    } : {
      subject: noticeText('{0} is live — good luck!', event.name),
      text: noticeText('Hi {0},\n\n"{1}" has just started. Watch the live scoreboard or check in for your turn:\n\n{2}\n\nDivingHQ', u.full_name, event.name, link),
    }), "[Event Live Notify Error]", { competingOnly: true });
  }

  // "Results are posted" email, fires when a meet flips to Completed.
  // Competing entrants only, same as the live email: a reserve who never
  // got in, or a withdrawn entry, wasn't in the event these results are for.
  function sendEventResultsEmails(event) {
    return sendEventAudienceEmails(event, (u, link) => ({
      subject: noticeText('Results posted — {0}{1}', event.name, u.for_child ? ` (${u.for_child})` : ""),
      text: u.for_child
        ? noticeText('Hi {0},\n\nResults for "{1}", which {2} dived in, are now available. See the recap and dive breakdown:\n\n{3}\n\nDivingHQ', u.full_name, event.name, u.for_child, link)
        : noticeText('Hi {0},\n\nResults for "{1}" are now available. View the full recap and dive breakdown:\n\n{2}\n\nDivingHQ', u.full_name, event.name, link),
    }), "[Event Results Notify Error]", { competingOnly: true });
  }

  // ---- money notifications ----------------------------------------
  // A payer must never be charged, refunded, or fined silently. Framing
  // copy is localised via the payer's stored locale (server-{xx}.json);
  // localise the product description too, keeping names from the linked rows.
  async function describePayment(p) {
    const one = async (sql, id) => id ? (await pool.query(sql, [id])).rows[0] : null;
    const ev = await one("SELECT name FROM events WHERE id = $1", p.event_id);
    const meet = await one("SELECT name FROM meets WHERE id = $1", p.meet_id);
    switch (p.subject_type) {
      case "event_entry":
        return meet ? noticeText('Meet registration — {0}', meet.name) : noticeText('Entry — {0}', ev?.name || "event");
      case "membership": {
        const fd = await one("SELECT name FROM fee_definitions WHERE id = $1", p.fee_definition_id);
        return fd?.name || noticeText('Membership');
      }
      case "club_affiliation":
      case "club_accreditation": {
        const fd = await one("SELECT name FROM fee_definitions WHERE id = $1", p.fee_definition_id);
        return fd?.name || (p.subject_type === "club_accreditation" ? noticeText('Club accreditation') : noticeText('Club affiliation'));
      }
      case "official_accreditation":
        return noticeText('{0} accreditation', p.payer_role_type || "official");
      case "scratch":
        return noticeText('Scratch penalty — {0}', ev?.name || "event");
      case "no_show":
        return noticeText('No-show penalty — {0}', ev?.name || "event");
      case "spectator_ticket":
        return noticeText('Spectator ticket — {0}', meet?.name || "meet");
      case "livestream":
        return noticeText('Livestream access — {0}', meet?.name || "meet");
      case "programme":
        return noticeText('Programme — {0}', meet?.name || "meet");
      case "meet_bundle":
        return noticeText('Meet bundle — {0}', meet?.name || "meet");
      case "fine": {
        const f = await one("SELECT reason FROM fines WHERE id = $1", p.fine_id);
        return f?.reason ? noticeText('Fine — {0}', f.reason) : noticeText('Fine');
      }
      case "donation":
        return noticeText('Donation');
      case "class_enrolment": {
        const enr = await one(
          "SELECT c.name FROM class_enrolments e JOIN classes c ON c.id = e.class_id WHERE e.id = $1",
          p.class_enrolment_id,
        );
        return enr?.name ? noticeText('Class: {0}', enr.name) : noticeText('Class enrolment');
      }
      default:
        return p.subject_type;
    }
  }

  const money = (cents, currency) => `${(cents / 100).toFixed(2)} ${currency || ""}`.trim();

  async function paymentAndPayer(paymentId) {
    const p = (await pool.query("SELECT * FROM payments WHERE id = $1", [paymentId])).rows[0];
    if (!p || !p.payer_user_id) return {}; // club-payer rows have no individual inbox
    const u = (await pool.query(
      "SELECT email, full_name, locale FROM users WHERE id = $1",
      [p.payer_user_id],
    )).rows[0];
    return { p, u };
  }

  // Receipt, sent when the webhook fulfils a payment.
  async function sendPaymentReceiptEmail(paymentId) {
    if (!mailer) return;
    try {
      const { p, u } = await paymentAndPayer(paymentId);
      if (!p || !u?.email) return;
      const t = tForSend({ locale: u.locale });
      const description = renderNotice(await describePayment(p), u.locale);
      await mailer.sendMail({
        from: fromAddress(),
        to: u.email, locale: u.locale,
        subject: t("emails.payment_receipt.subject", { app_name: APP_NAME }),
        text: [
          t("emails.common.greeting", { name: u.full_name }),
          "",
          t("emails.payment_receipt.body", { amount: money(p.amount_cents, p.currency), description }),
          "",
          t("emails.payment_receipt.footer", { link: `${baseUrl()}/payment-history` }),
          "",
          APP_NAME,
        ].join("\n"),
      });
    } catch (err) {
      console.error("[Receipt Email Error]", err.message);
    }
  }

  // Refund notice: full or partial, API- or dashboard- or dispute-initiated.
  async function sendPaymentRefundedEmail(paymentId) {
    if (!mailer) return;
    try {
      const { p, u } = await paymentAndPayer(paymentId);
      if (!p || !u?.email) return;
      const t = tForSend({ locale: u.locale });
      const description = renderNotice(await describePayment(p), u.locale);
      await mailer.sendMail({
        from: fromAddress(),
        to: u.email, locale: u.locale,
        subject: t("emails.payment_refunded.subject", { app_name: APP_NAME }),
        text: [
          t("emails.common.greeting", { name: u.full_name }),
          "",
          t("emails.payment_refunded.body", {
            amount: money(p.refunded_amount_cents || p.amount_cents, p.currency),
            description,
          }),
          "",
          APP_NAME,
        ].join("\n"),
      });
    } catch (err) {
      console.error("[Refund Email Error]", err.message);
    }
  }

  // "A fine has been issued to you", the fined person must hear about a
  // debt the moment it exists, not when they stumble on /charges.
  async function sendFineIssuedEmail(fineId) {
    if (!mailer) return;
    try {
      const f = (await pool.query(
        `SELECT f.amount_cents, f.currency, f.reason, u.email, u.full_name, u.locale
           FROM fines f JOIN users u ON u.id = f.liable_user_id WHERE f.id = $1`,
        [fineId],
      )).rows[0];
      if (!f?.email) return;
      const t = tForSend({ locale: f.locale });
      await mailer.sendMail({
        from: fromAddress(),
        to: f.email,
        subject: t("emails.fine_issued.subject", { app_name: APP_NAME }),
        text: [
          t("emails.common.greeting", { name: f.full_name }),
          "",
          t("emails.fine_issued.body", { amount: money(f.amount_cents, f.currency), reason: f.reason }),
          "",
          t("emails.fine_issued.footer", { link: `${baseUrl()}/charges` }),
          "",
          APP_NAME,
        ].join("\n"),
      });
    } catch (err) {
      console.error("[Fine Email Error]", err.message);
    }
  }

  // Appeal adjudicated: upheld (fine waived) or dismissed (owed again).
  // Without this the outcome was invisible, dismissed appeals silently
  // reverted to 'owed' and upheld ones silently vanished.
  async function sendAppealDecisionEmail(fineId, decision) {
    if (!mailer) return;
    try {
      const f = (await pool.query(
        `SELECT f.amount_cents, f.currency, u.email, u.full_name, u.locale
           FROM fines f JOIN users u ON u.id = f.liable_user_id WHERE f.id = $1`,
        [fineId],
      )).rows[0];
      if (!f?.email) return;
      const t = tForSend({ locale: f.locale });
      const ns = decision === "upheld" ? "emails.appeal_upheld" : "emails.appeal_dismissed";
      await mailer.sendMail({
        from: fromAddress(),
        to: f.email,
        subject: t(`${ns}.subject`, { app_name: APP_NAME }),
        text: [
          t("emails.common.greeting", { name: f.full_name }),
          "",
          t(`${ns}.body`, { amount: money(f.amount_cents, f.currency), link: `${baseUrl()}/charges` }),
          "",
          APP_NAME,
        ].join("\n"),
      });
    } catch (err) {
      console.error("[Appeal Email Error]", err.message);
    }
  }

  // Free-form alert to the platform operator (disputes, auto-refunds…).
  // English on purpose, the operator runs the platform.
  async function sendOperatorAlertEmail({ subject, text }) {
    if (!mailer) return;
    try {
      const to = process.env.PLATFORM_OPS_EMAIL || fromAddress();
      if (!to) return;
      await mailer.sendMail({ from: fromAddress(), to, subject: noticeText('[DivingHQ] {0}', subject), text });
    } catch (err) {
      console.error("[Operator Alert Email Error]", err.message);
    }
  }

  // Alert the platform operator when a payout TRANSFER FAILS. Success
  // needs no email, the Stripe transfer is automatic and the recipient
  // sees it in-app; a failure (e.g. onboarding lapsed, account restricted)
  // is the only thing that wants a human. Recipient is PLATFORM_OPS_EMAIL
  // (falls back to EMAIL_FROM). Fire-and-forget.
  async function sendPayoutFailedEmail({ orgId = null, clubId = null, payouts = [] }) {
    const failed = (payouts || []).filter((p) => p.status === "failed");
    if (!mailer || !failed.length) return;
    try {
      const to = process.env.PLATFORM_OPS_EMAIL || fromAddress();
      if (!to) return;
      const who = orgId
        ? (await pool.query("SELECT name FROM organisations WHERE id = $1", [orgId])).rows[0]
        : (await pool.query("SELECT name FROM clubs WHERE id = $1", [clubId])).rows[0];
      const name = who?.name || (orgId ? "an organisation" : "a club");
      const lines = failed
        .map((p) => `  - ${(p.amount_cents / 100).toFixed(2)} ${p.currency} (payout ${p.id})${p.error ? " — " + p.error : ""}`)
        .join("\n");
      const subject = `[DivingHQ] Payout transfer FAILED — ${name}`;
      const text = `A Stripe transfer failed for ${name} (${orgId ? "federation" : "club"}):\n\n${lines}\n\nThe balance was restored, so they can withdraw again once the issue (usually incomplete onboarding) is resolved. Check the recipient's Connect account in the Stripe dashboard.\n\nDivingHQ`;
      await mailer.sendMail({ from: fromAddress(), to, subject, text });
    } catch (err) {
      console.error("[Payout Failed Notify Error]", err.message);
    }
  }

  // A junior turning 13 takes their profile over (routes/juniors.js): one
  // email to the address a parent or the club typed in, with a link that
  // lasts a week. Uses the language of the invitation request. Says whether it went,
  // so the route can tell the adult when this server can't send email at
  // all instead of pretending.
  async function sendJuniorHandoverEmail({ to, juniorName, clubName, senderName, token, expiresAt }) {
    if (!mailer) return { sent: false, reason: "not_configured" };
    const link = `${baseUrl()}/junior-handover?token=${encodeURIComponent(token)}`;
    const until = expiresAt ? new Date(expiresAt).toUTCString().replace(/ \d\d:\d\d:\d\d GMT$/, "") : null;
    const text = [
      serviceText('Hi {0},', juniorName),
      "",
      serviceText('{0} has set things up so you can look after your own DivingHQ profile now that you\'re 13.', senderName || serviceText('Your club'))
        + serviceText('{0} with all your results.', clubName ? serviceText(' It\'s the one {0} has been running for you,', clubName) : ""),
      "",
      serviceText('Open this link to choose a username and password:'),
      link,
      "",
      until ? serviceText('The link works once, until {0}.', until) : serviceText('The link works once.'),
      "",
      serviceText('If you weren\'t expecting this, you can ignore it.'),
      "",
      "DivingHQ",
    ].join("\n");
    try {
      await mailer.sendMail({ from: fromAddress(), to, subject: serviceText('Your DivingHQ profile is ready for you'), text });
      return { sent: true };
    } catch (err) {
      console.error("[Junior Handover Email Error]", err.message);
      return { sent: false, reason: "send_failed" };
    }
  }

  return {
    hashFingerprint,
    sendJuniorHandoverEmail,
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
    sendPayoutFailedEmail,
    sendPaymentReceiptEmail,
    sendPaymentRefundedEmail,
    sendFineIssuedEmail,
    sendAppealDecisionEmail,
    sendOperatorAlertEmail,
    sendNoticeEmail,
    sendClaimEmail,
  };
};
