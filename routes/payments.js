const { serviceText } = require('../lib/service-copy.js');
// routes/payments.js: payment endpoints (platform is merchant of record).
//
// Fee configuration, diver/member/club checkout, refunds, and the payout
// ledger. Every charge lands on the PLATFORM's own Stripe account (PR #94
// retired the earlier Connect direct-charge model); who is owed what is
// tracked in our own ledger (lib/payout-ledger.js) and paid out as Stripe
// Connect transfers to each federation's or club's recipient account
// (PR #105). /api/admin/payouts below is the operator's read-only view of
// that. See migration 075 and lib/stripe.js for the fund-flow model and
// lib/fee-pricing.js for the price + fee math.
//
// Factory pattern (matches the other route modules). The Stripe webhook
// lives in routes/stripe-webhook.js, it needs the raw body, so it can't
// share this JSON-parsed router.
//
// Auth model:
//   * Onboarding + membership-fee config → org_admin of that org.
//   * Event entry-fee config             → requireEventManager.
//   * Read "what will this cost me?"      → optionalAuth (member-aware).
//   * Checkout                           → any signed-in user (the payer).
//   * Refunds                            → org_admin / meet_manager.
// Org-scoped routes use the sysadmin-bypass pattern: sysadmin passes,
// otherwise the URL's org must equal req.user.org_id.

const express = require("express");
const { resolvePrice, priceCharge } = require("../lib/fee-pricing");
const { recordAudit, auditFromReq } = require("../lib/audit");
const ledger = require("../lib/payout-ledger");
const { CLUB_SEAT_SQL } = require("../lib/middleware");
const { uuidParams } = require("../lib/uuid-params");
const { fromStripeAmount, toAlpha2 } = require("../lib/stripe");
const {
  canReconcile, attachCheckoutSession, retirePendingPayment, retireBlocked, resumeOrRetireCheckout, applyFullRefundSideEffects,
} = require("../lib/payment-lifecycle");

const APP_BASE_URL =
  process.env.APP_BASE_URL || process.env.CORS_ORIGIN || "http://localhost:5173";

// Validate + normalise an incoming price-variant array. Returns
// { prices } or { error }. { flat: true } is for fees that can only ever
// have one price for everyone (late fees, penalties, access, bundles,
// club and official fees): every row is still validated, then the first
// one is kept as audience 'all' with no window. A member-only or windowed
// variant there would just vanish at resolve time, since those resolve
// with isMember:false at now.
function validatePrices(prices, { flat = false } = {}) {
  const AUDIENCES = ["all", "member", "non_member"];
  const out = [];
  for (const p of prices) {
    const amount = Number(p.amount_cents);
    // Minimum 1.00: a 0 (or sub-minimum) variant is never chargeable.
    // Stripe refuses tiny charges, and a blank editor row silently parsed
    // to 0 would win "cheapest applicable price" for EVERYONE. Free things
    // are modelled by not configuring a fee at all, not by a 0 price.
    if (!Number.isInteger(amount) || amount < 100) {
      return { error: serviceText('Each price needs an integer amount_cents of at least 100 (1.00). For something free, remove the fee instead.') };
    }
    const label = String(p.label || "standard").slice(0, 40);
    const audience = AUDIENCES.includes(p.audience) ? p.audience : "all";
    out.push({
      label,
      amount_cents: amount,
      audience,
      starts_at: p.starts_at || null,
      ends_at: p.ends_at || null,
    });
  }
  if (flat) return { prices: [{ ...out[0], audience: "all", starts_at: null, ends_at: null }] };
  return { prices: out };
}

// Shape a fee_definition (+ all its variants) for the admin editors,
// which need the full config, not just the buyer's resolved price.
async function feeConfigResponse(db, feeRow) {
  const prices = (
    await db.query(
      `SELECT id, label, amount_cents, audience, starts_at, ends_at
         FROM fee_prices WHERE fee_definition_id = $1 ORDER BY amount_cents`,
      [feeRow.id],
    )
  ).rows;
  return {
    id: feeRow.id,
    currency: feeRow.currency,
    fee_payer: feeRow.fee_payer,
    refund_policy: feeRow.refund_policy,
    refund_deadline: feeRow.refund_deadline,
    membership_period: feeRow.membership_period,
    late_fee_trigger: feeRow.late_fee_trigger,
    prices,
  };
}

module.exports = function createPaymentsRouter({
  pool,
  verifyToken,
  optionalAuth,
  requireOrgRole,
  requireEventManager,
  requireMeetEditor,
  requireClubAdmin,
  requireSystemAdmin = (req, res) => res.status(403).json({ error: serviceText('Forbidden') }),
  logger,
  payments,
  email = null,
}) {
  const router = express.Router();
  // Malformed path ids fall through to a 404 (lib/uuid-params).
  uuidParams(router, "id");

  // club_affiliation / club_accreditation share all plumbing and differ
  // only by scope + the club_affiliations.kind they grant. One mapper
  // keeps the URL `kind` param and the DB scope in lockstep.
  function clubScope(kind) {
    return kind === "accreditation" ? "club_accreditation" : "club_affiliation";
  }

  // Renewable purchases (membership, club affiliation/accreditation,
  // official accreditation): migration 080 narrowed their one-live indexes
  // to pending-only so year-2 renewals aren't blocked forever by year-1's
  // paid row. "Don't accidentally buy twice" lives here, then: buying is
  // refused while an active grant is more than this many days from expiry;
  // inside the window a purchase is a RENEWAL and the webhook extends the
  // grant from the current period_end (no paid-for days lost).
  const RENEWAL_WINDOW_DAYS = 30;

  // 409 when an active grant makes this purchase premature. `sql` must
  // select MAX(period_end) AS until for grants still active beyond the
  // renewal window.
  async function refuseOutsideRenewalWindow({ sql, params, what }) {
    const row = (await pool.query(sql, params)).rows[0];
    if (row && row.until) {
      const until = new Date(row.until).toISOString().slice(0, 10);
      const err = new Error(
        serviceText('{0} is active until {1} — renewals open {2} days before it ends.', what, until, RENEWAL_WINDOW_DAYS),
      );
      err.status = 409;
      throw err;
    }
  }

  // Roles an official can be accredited for. Matches fee_definitions.role_type
  // (migration 067) and the org_roles the app issues. Allowlisted, so a fee
  // or checkout can't be created for an arbitrary role string.
  const OFFICIAL_ROLES = ["judge", "referee", "coach", "meet_manager"];

  // Entry-penalty kinds. The scope/subject_type IS the kind. Admin-issued
  // debits (entry_charges), settled out-of-band by the entrant or waived.
  const PENALTY_KINDS = ["scratch", "no_show"];
  function penaltyLabel(kind) {
    return kind === "no_show" ? serviceText('No-show penalty') : serviceText('Scratch penalty');
  }

  // Meet-level access purchases (a signed-in buyer pays the federation).
  const ACCESS_KINDS = ["spectator_ticket", "livestream", "programme"];
  const ACCESS_LABELS = {
    spectator_ticket: serviceText('Spectator ticket'),
    livestream: serviceText('Livestream access'),
    programme: "Programme",
  };

  // Refuse every payment route cleanly when Stripe isn't configured,
  // rather than 500-ing deeper in.
  function ensurePayments(res) {
    if (!payments.enabled) {
      res.status(503).json({ error: serviceText('Payments are not configured on this server.') });
      return false;
    }
    return true;
  }

  function ownsOrg(req, orgId) {
    return req.user.is_system_admin || req.user.org_id === orgId;
  }

  // Meet-scoped editor routes: the meet has to exist (404) and belong to
  // the caller's org (403, sysadmin passes). Returns the meet's org_id, or
  // null once the error response has gone out.
  async function loadOwnedMeet(req, res, meetId) {
    const m = await pool.query("SELECT org_id FROM meets WHERE id = $1", [meetId]);
    if (!m.rows.length) {
      res.status(404).json({ error: serviceText('Meet not found') });
      return null;
    }
    const orgId = m.rows[0].org_id;
    if (!ownsOrg(req, orgId)) {
      res.status(403).json({ error: serviceText('Forbidden') });
      return null;
    }
    return orgId;
  }

  // The federation fields pricing and checkout read. undefined when the
  // org doesn't exist, same as the inline lookups this replaced.
  async function loadOrg(orgId) {
    return (await pool.query(
      "SELECT id, name, default_currency, platform_fee_bps FROM organisations WHERE id = $1",
      [orgId],
    )).rows[0];
  }

  // Every fee editor needs at least one price row. 400s and returns false
  // when there isn't one. It's deliberately not folded into validatePrices:
  // some handlers run it before checking other fields, and moving it would
  // change which 400 a request with several problems gets back.
  function requirePrices(body, res) {
    if (Array.isArray(body.prices) && body.prices.length) return true;
    res.status(400).json({ error: serviceText('At least one price variant is required.') });
    return false;
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  async function validateGuardian(req, rawSubjectUserId) {
    // Query strings hand us arrays when a param repeats, and any
    // non-uuid would make Postgres throw 22P02 and surface as a 500.
    // Not a guardian of a thing that can't exist, so: 403.
    const subjectUserId = Array.isArray(rawSubjectUserId)
      ? rawSubjectUserId[0]
      : rawSubjectUserId;
    if (!subjectUserId || subjectUserId === req.user.id) return null;
    if (typeof subjectUserId !== "string" || !UUID_RE.test(subjectUserId)) {
      const err = new Error(serviceText('You are not an approved guardian of this user.'));
      err.status = 403;
      throw err;
    }
    const found = (await pool.query(
      `SELECT 1 FROM guardians
        WHERE guardian_user_id = $1 AND dependent_user_id = $2
          AND org_id = $3 AND status = 'approved'
        LIMIT 1`,
      [req.user.id, subjectUserId, req.user.org_id],
    )).rows.length > 0;
    if (!found) {
      const err = new Error(serviceText('You are not an approved guardian of this user.'));
      err.status = 403;
      throw err;
    }
    return subjectUserId;
  }

  // Buyer-facing reads take ?subject_user_id= so a guardian's card shows
  // the dependent's price and status. Returns who the read is about: the
  // dependent when the caller is their approved guardian, otherwise the
  // caller (null for an anonymous read). A subject needs a signed-in
  // guardian, anyone else gets validateGuardian's 403, so the param can't
  // be used to look up whether a stranger has paid or is a member.
  async function readBeneficiary(req) {
    const raw = req.query.subject_user_id;
    if (raw !== undefined && raw !== "") {
      if (!req.user) {
        const err = new Error(serviceText('You are not an approved guardian of this user.'));
        err.status = 403;
        throw err;
      }
      const subject = await validateGuardian(req, raw);
      if (subject) return subject;
    }
    return req.user ? req.user.id : null;
  }

  // "Can the caller act on something that belongs to ownerUserId?"
  // Yes if it's their own, yes if they're that person's approved
  // guardian, 403 otherwise. Returns true when the caller is acting on
  // somebody else's behalf, wich the payment row needs to know so the
  // ledger records who owes versus who paid.
  //
  // Fines and entry charges used to compare owner to req.user.id and
  // 403 on any mismatch, which meant a parent could buy their child a
  // membership but not settle the child's late-scratch penalty.
  //
  // recordOrgId closes a gap the guardian link opens up. Guardian
  // authority is scoped to one federation (guardians.org_id), but a
  // dependent can move federations via the org_transfer flow in
  // routes/club-changes.js, wich leaves the approved link behind
  // pointing at the old org. Without this check the parent keeps
  // reaching into their child's records in a federation they have no
  // standing in. Acting on your own records is unaffected, so a diver
  // who transfers can still settle debts their old federation issued.
  async function assertCanActFor(req, ownerUserId, recordOrgId = null) {
    if (ownerUserId === req.user.id) return false;
    await validateGuardian(req, ownerUserId);
    if (recordOrgId && recordOrgId !== req.user.org_id) {
      const err = new Error(serviceText('You are not an approved guardian of this user.'));
      err.status = 403;
      throw err;
    }
    return true;
  }

  // Balance (minor units) the platform still owes a federation. The math
  // (fee prorated on partial refunds, per-currency buckets, recipient_type
  // 'org' so class-enrolment money never double-counts into the federation)
  // lives in lib/payout-ledger.js, shared with the club ledger and the
  // auto-withdraw sweeper.
  const orgBalancesByCurrency = (orgId, db = pool) => ledger.orgBalancesByCurrency(orgId, db);

  // What the payer is actually CHARGED for a resolved price: the platform
  // fee is added on top under 'pass_to_payer'. Buyer-facing reads expose
  // this as payer_total_cents so the quoted figure always matches the
  // Stripe Checkout total (quoting the base while charging base+fee was a
  // trust-destroying surprise at pay time).
  function payerTotalCents(def, org, baseAmountCents) {
    if (baseAmountCents == null) return null;
    const feeBps = resolveFeeBps(def, org);
    if (feeBps == null) return baseAmountCents;
    return priceCharge({ baseAmountCents, feeBps, feePayer: def.fee_payer }).chargeAmountCents;
  }

  // Is this user an active member of the org right now?
  async function isActiveMember(db, orgId, userId) {
    if (!userId) return false;
    const r = await db.query(
      `SELECT 1 FROM memberships
        WHERE org_id = $1 AND user_id = $2 AND status = 'active' AND period_end > now()
        LIMIT 1`,
      [orgId, userId],
    );
    return r.rows.length > 0;
  }

  // Upsert a single active fee_definition (+ replace its price variants)
  // for an (org, scope, + entity/qualifier tuple). The identity tuple is
  // (org, scope, event_id, meet_id, club_id, role_type, discipline, tier),
  // matching Migration 067's unique index, so e.g. one event can carry a
  // separate entry fee per discipline, and one org a separate membership
  // fee per tier. Runs in one transaction. Returns feeId.
  async function upsertFee({
    orgId, scope, name, body, cleanPrices,
    eventId = null, meetId = null, clubId = null,
    roleType = null, discipline = null, tier = null,
  }) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query(
        `SELECT id FROM fee_definitions
          WHERE org_id = $1 AND scope = $2 AND active
            AND event_id   IS NOT DISTINCT FROM $3
            AND meet_id    IS NOT DISTINCT FROM $4
            AND club_id    IS NOT DISTINCT FROM $5
            AND role_type  IS NOT DISTINCT FROM $6
            AND discipline IS NOT DISTINCT FROM $7
            AND tier       IS NOT DISTINCT FROM $8
          LIMIT 1`,
        [orgId, scope, eventId, meetId, clubId, roleType, discipline, tier],
      );
      const membershipPeriod = scope === "membership" ? body.membership_period || "annual" : null;
      const lateFeeTrigger = body.late_fee_trigger || null;
      const suggested = Array.isArray(body.suggested_amounts) ? body.suggested_amounts : null;
      let feeId;
      if (existing.rows.length) {
        feeId = existing.rows[0].id;
        await client.query(
          `UPDATE fee_definitions
              SET currency = $2,
                  fee_payer = COALESCE($3, fee_payer),
                  refund_policy = COALESCE($4, refund_policy),
                  refund_deadline = $5,
                  membership_period = $6,
                  late_fee_trigger = $7,
                  suggested_amounts = $8
            WHERE id = $1`,
          [feeId, body.currency || null, body.fee_payer || null, body.refund_policy || null,
           body.refund_deadline || null, membershipPeriod, lateFeeTrigger, suggested],
        );
        await client.query("DELETE FROM fee_prices WHERE fee_definition_id = $1", [feeId]);
      } else {
        const ins = await client.query(
          `INSERT INTO fee_definitions
              (org_id, scope, event_id, meet_id, club_id, role_type, discipline, tier,
               name, currency, fee_payer, refund_policy, refund_deadline,
               membership_period, late_fee_trigger, suggested_amounts)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11,'absorb'),
                   COALESCE($12,'full'), $13, $14, $15, $16)
           RETURNING id`,
          [orgId, scope, eventId, meetId, clubId, roleType, discipline, tier,
           name, body.currency || null, body.fee_payer || null, body.refund_policy || null,
           body.refund_deadline || null, membershipPeriod, lateFeeTrigger, suggested],
        );
        feeId = ins.rows[0].id;
      }
      for (const p of cleanPrices) {
        await client.query(
          `INSERT INTO fee_prices
              (fee_definition_id, label, amount_cents, audience, starts_at, ends_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [feeId, p.label, p.amount_cents, p.audience, p.starts_at, p.ends_at],
        );
      }
      await client.query("COMMIT");
      return feeId;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  // Resolve an event's late-entry surcharge, if one is configured AND its
  // trigger moment has passed. The late_entry fee is a flat surcharge
  // (audience 'all') added on top of the base entry fee once the chosen
  // event deadline (entries close / dive list locks) is reached. Returns
  // { feeId, surchargeCents, applies, trigger, triggerAt } or null when no
  // late fee exists. `applies` requires the event to actually carry the
  // trigger timestamp and now to be at/after it, mirroring the deadline
  // check in routes/coach.js.
  async function resolveLateFee(db, eventId) {
    const r = await db.query(
      `SELECT fd.id, fd.late_fee_trigger, e.entries_close_at, e.dive_list_locks_at
         FROM fee_definitions fd
         JOIN events e ON e.id = fd.event_id
        WHERE fd.event_id = $1 AND fd.scope = 'late_entry' AND fd.active
        LIMIT 1`,
      [eventId],
    );
    if (!r.rows.length) return null;
    const def = r.rows[0];
    const prices = (await db.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [def.id])).rows;
    const chosen = resolvePrice(prices, { isMember: false });
    if (!chosen) return null;
    const triggerAt = def.late_fee_trigger === "dive_list_locks_at"
      ? def.dive_list_locks_at
      : def.entries_close_at;
    const applies = !!triggerAt && Date.now() >= new Date(triggerAt).getTime();
    return { feeId: def.id, surchargeCents: chosen.amount_cents, applies, trigger: def.late_fee_trigger, triggerAt };
  }

  // The price variant this buyer pays right now, or the 409 they see when
  // no variant is on sale (outside every window, or member-only).
  function requireChosenPrice(prices, opts) {
    const chosen = resolvePrice(prices, opts);
    if (!chosen) {
      const err = new Error(serviceText('This isn\'t open for purchase right now.'));
      err.status = 409;
      throw err;
    }
    return chosen;
  }

  // Every checkout needs a currency before it can charge. Returns it, or
  // throws the 409 the payer sees when their federation hasn't set one.
  function requireCurrency(currency) {
    if (!currency) {
      const err = new Error(serviceText('The federation\'s currency is not configured.'));
      err.status = 409;
      throw err;
    }
    return currency;
  }

  // The platform fee rate: a fee definition's own override if it has one,
  // else the federation's default. Fines have no fee definition, so they
  // get the federation's rate.
  function resolveFeeBps(fee, org) {
    return fee?.platform_fee_bps != null ? fee.platform_fee_bps : org?.platform_fee_bps;
  }

  // Second half of every checkout: open the Stripe session for a payment
  // row we just inserted and stamp the session id on it. afterStamp (the
  // fine / entry-charge link back to the payment) runs inside the same
  // try. If any of it throws, the row is marked failed so its one-live
  // slot comes free, and the error goes back to the caller. Pass either a
  // return-page `flow` or explicit success/cancel URLs.
  async function openCheckoutSession({
    paymentId, currency, chargeAmountCents, applicationFeeCents, productName,
    customerEmail, metadata, flow, successUrl, cancelUrl, afterStamp,
  }) {
    try {
      const session = await payments.createCheckoutSession({
        currency,
        chargeAmountCents,
        applicationFeeCents,
        productName,
        customerEmail,
        clientReferenceId: paymentId,
        metadata,
        successUrl: successUrl || `${APP_BASE_URL}/payments/return?status=paid&flow=${flow}`,
        cancelUrl: cancelUrl || `${APP_BASE_URL}/payments/return?status=canceled&flow=${flow}`,
      });
      await attachCheckoutSession({ pool, payments, logger }, paymentId, session.id);
      if (afterStamp) await afterStamp();
      return { url: session.url, paymentId };
    } catch (err) {
      // Stripe failed after we inserted the row, so release the slot.
      await pool.query("UPDATE payments SET status = 'failed' WHERE id = $1 AND status = 'pending'", [paymentId]);
      throw err;
    }
  }

  // Shared checkout core. Resolves the price for the payer, records a
  // pending payment, and opens a Checkout Session on the platform account
  // (the money is owed to the federation in our ledger). An optional
  // `surchargeCents` (the late-entry fee)
  // is added to the resolved base price before the platform-fee math, so
  // the whole charge (base + surcharge) flows through one payment and
  // DivingHQ's cut applies to the total. Returns { url, paymentId } or throws.
  async function startCheckout({ req, org, fee, prices, subjectType, eventId, meetId = null, productName, successUrl, cancelUrl, surchargeCents = 0, subjectUserId = null }) {
    const userId = req.user.id;
    const beneficiaryId = subjectUserId || userId;
    const member = await isActiveMember(pool, org.id, beneficiaryId);
    // A payer buying membership isn't a member yet, so resolve at the
    // 'all' tier; entry checkout is member-aware.
    const chosen = requireChosenPrice(prices, { isMember: subjectType === "membership" ? false : member });
    const currency = requireCurrency(fee.currency || org.default_currency);
    if (subjectType === "membership") {
      await refuseOutsideRenewalWindow({
        sql: `SELECT MAX(period_end) AS until FROM memberships
               WHERE org_id = $1 AND user_id = $2 AND tier IS NOT DISTINCT FROM $3
                 AND status = 'active'
                 AND period_end > CURRENT_DATE + make_interval(days => $4)`,
        params: [org.id, beneficiaryId, fee.tier ?? null, RENEWAL_WINDOW_DAYS],
        what: subjectUserId ? serviceText('This membership') : serviceText('Your membership'),
      });
    }
    const feeBps = resolveFeeBps(fee, org);
    const { chargeAmountCents, applicationFeeCents } = priceCharge({
      baseAmountCents: chosen.amount_cents + (surchargeCents || 0),
      feeBps,
      feePayer: fee.fee_payer,
    });

    // If a late surcharge now applies, retire any stale pending payment that
    // was opened (and priced) BEFORE the deadline. Otherwise the diver could
    // return to that cheaper, still-valid Checkout session and dodge the
    // surcharge. Expire its Stripe session and free the one-live-payment slot
    // so the fresh, correctly-priced row can be inserted. Same-priced pending
    // rows are left alone (they collide → 409 "in progress", which is right).
    //
    // Keyed on the beneficiary like the one-live index is. Matching on the
    // payer meant a guardian checking out for one child could expire the
    // pending checkout they'd opened for a sibling.
    if (surchargeCents > 0 && subjectType === "event_entry") {
      const stale = (await pool.query(
        `SELECT id, status, stripe_checkout_session, amount_cents FROM payments
          WHERE event_id = $1 AND COALESCE(subject_user_id, payer_user_id) = $2
            AND fee_definition_id = $3
            AND subject_type = 'event_entry' AND status = 'pending'
          LIMIT 1`,
        [eventId, beneficiaryId, fee.id],
      )).rows[0];
      if (stale && stale.amount_cents < chargeAmountCents) {
        const outcome = await retirePendingPayment({ pool, payments, logger }, stale);
        if (outcome === "paid") {
          throw Object.assign(new Error(serviceText('This entry has already been paid for.')), { status: 409 });
        }
        if (outcome === "unavailable") {
          throw Object.assign(new Error(serviceText('Couldn\'t check the existing payment attempt with Stripe — please try again.')), { status: 503 });
        }
      }
    }

    // Record the pending payment first. The unique partial index blocks a
    // second live payment for the same slot; a blocked insert resumes the
    // earlier attempt's still-open session or retires a dead one and
    // retries (see insertPaymentOrResume).
    // subject_user_id has no default, so a NULL here (buying for
    // yourself) is the same row as leaving the column out.
    //
    // findBlocking has to match what the one-live indexes key on
    // (migration 083): COALESCE(subject_user_id, payer_user_id). On
    // payer_user_id alone it never found a guardian's own row for their
    // child, so every retry dead-ended in a 409 until Stripe expired the
    // session. And because the dependent and a guardian can now both be
    // mid-checkout on the same slot, actingUserId makes sure one of them
    // is never resumed into the other's Stripe session.
    const feeScoped = subjectType === "event_entry" || subjectType === "membership";
    const attempt = await insertPaymentOrResume({
      insert: async () => (await pool.query(
        `INSERT INTO payments
            (org_id, fee_definition_id, payer_user_id, subject_user_id, subject_type, event_id, meet_id,
             amount_cents, platform_fee_cents, currency, fee_payer, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending')
         RETURNING id`,
        [org.id, fee.id, userId, subjectUserId || null, subjectType, eventId || null, meetId || null,
         chargeAmountCents, applicationFeeCents, currency, fee.fee_payer],
      )).rows[0].id,
      findBlocking: async () => (await pool.query(
        `SELECT id, status, stripe_checkout_session, payer_user_id FROM payments
          WHERE subject_type = $1 AND COALESCE(subject_user_id, payer_user_id) = $2
            AND event_id IS NOT DISTINCT FROM $3 AND meet_id IS NOT DISTINCT FROM $4
            AND ($5::boolean = false OR fee_definition_id = $6)
            AND status IN ('pending', 'paid')
          ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 1`,
        [subjectType, beneficiaryId, eventId || null, meetId || null, feeScoped, fee.id],
      )).rows[0],
      actingUserId: userId,
      alreadyDoneMessage: subjectUserId
        ? serviceText('A payment is already in progress or completed for this dependent.')
        : serviceText('You already have a payment in progress or completed for this.'),
    });
    if (attempt.resumedUrl) return { url: attempt.resumedUrl, paymentId: attempt.paymentId };
    const paymentId = attempt.paymentId;

    return openCheckoutSession({
      paymentId, currency, chargeAmountCents, applicationFeeCents, productName,
      customerEmail: req.user.email,
      metadata: {
        payment_id: paymentId,
        scope: subjectType,
        org_id: org.id,
        user_id: userId,
        ...(eventId ? { event_id: eventId } : {}),
        ...(meetId ? { meet_id: meetId } : {}),
      },
      successUrl,
      cancelUrl,
    });
  }

  // Club-payer checkout core. A CLUB (not an individual) pays the
  // federation an affiliation/accreditation fee. payer_type='club' with
  // no payer_user_id, so this can't reuse startCheckout (which is the
  // member-aware individual path). The platform collects it and the ledger
  // owes the federation, less DivingHQ's cut.
  async function startClubCheckout({ req, org, club, fee, prices, kind }) {
    const chosen = requireChosenPrice(prices, { isMember: false });
    const currency = requireCurrency(fee.currency || org.default_currency);
    const subjectType = clubScope(kind);
    await refuseOutsideRenewalWindow({
      sql: `SELECT MAX(period_end) AS until FROM club_affiliations
             WHERE org_id = $1 AND club_id = $2 AND kind = $3
               AND status = 'active'
               AND period_end > CURRENT_DATE + make_interval(days => $4)`,
      params: [org.id, club.id, kind, RENEWAL_WINDOW_DAYS],
      what: serviceText('This club\'s {0}', kind),
    });
    const feeBps = resolveFeeBps(fee, org);
    const { chargeAmountCents, applicationFeeCents } = priceCharge({
      baseAmountCents: chosen.amount_cents,
      feeBps,
      feePayer: fee.fee_payer,
    });

    // payer_club_id = the paying club; club_id = the subject club (same
    // here). The one-live-club partial index blocks a second live payment
    // for the same club+fee.
    const attempt = await insertPaymentOrResume({
      insert: async () => (await pool.query(
        `INSERT INTO payments
            (org_id, fee_definition_id, payer_type, payer_club_id, club_id, subject_type,
             amount_cents, platform_fee_cents, currency, fee_payer, status)
         VALUES ($1, $2, 'club', $3, $3, $4, $5, $6, $7, $8, 'pending')
         RETURNING id`,
        [org.id, fee.id, club.id, subjectType, chargeAmountCents, applicationFeeCents, currency, fee.fee_payer],
      )).rows[0].id,
      findBlocking: async () => (await pool.query(
        `SELECT id, status, stripe_checkout_session FROM payments
          WHERE subject_type IN ('club_affiliation', 'club_accreditation')
            AND payer_club_id = $1 AND fee_definition_id = $2
            AND status IN ('pending', 'paid')
          ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 1`,
        [club.id, fee.id],
      )).rows[0],
      alreadyDoneMessage: serviceText('This club already has a payment in progress or completed for this.'),
    });
    if (attempt.resumedUrl) return { url: attempt.resumedUrl, paymentId: attempt.paymentId };
    const paymentId = attempt.paymentId;

    return openCheckoutSession({
      paymentId, currency, chargeAmountCents, applicationFeeCents,
      productName: serviceText('{0} club {1} — {2}', org.name, kind, club.name),
      customerEmail: req.user.email,
      metadata: {
        payment_id: paymentId,
        scope: subjectType,
        org_id: org.id,
        club_id: club.id,
        initiated_by: req.user.id,
      },
      flow: "club",
    });
  }

  // Resolve the club fee that applies to one club: prefer a club-specific
  // definition, else the org-wide template (club_id NULL). Returns the
  // fee_definitions row or null.
  async function resolveClubFee(db, orgId, scope, clubId) {
    const r = await db.query(
      `SELECT * FROM fee_definitions
        WHERE org_id = $1 AND scope = $2 AND active
          AND (club_id = $3 OR club_id IS NULL)
        ORDER BY club_id NULLS LAST
        LIMIT 1`,
      [orgId, scope, clubId],
    );
    return r.rows[0] || null;
  }

  // Resolve the org-wide accreditation fee for a role (meet_id NULL = annual,
  // org-wide). Returns the fee_definitions row or null.
  async function resolveOfficialFee(db, orgId, roleType) {
    const r = await db.query(
      `SELECT * FROM fee_definitions
        WHERE org_id = $1 AND scope = 'official_accreditation' AND active
          AND role_type = $2 AND meet_id IS NULL
        LIMIT 1`,
      [orgId, roleType],
    );
    return r.rows[0] || null;
  }

  // Official self-pays the federation for a role accreditation. payer_type
  // 'official_role' carries the role on the payment (payer_role_type), and the
  // one-live-official index blocks a second live payment for the same
  // user+role+fee. The ledger owes it to the federation.
  async function startOfficialCheckout({ req, org, fee, prices, roleType }) {
    const userId = req.user.id;
    const chosen = requireChosenPrice(prices, { isMember: false });
    const currency = requireCurrency(fee.currency || org.default_currency);
    await refuseOutsideRenewalWindow({
      sql: `SELECT MAX(period_end) AS until FROM official_accreditations
             WHERE org_id = $1 AND user_id = $2 AND role_type = $3 AND meet_id IS NULL
               AND status = 'active'
               AND period_end > CURRENT_DATE + make_interval(days => $4)`,
      params: [org.id, userId, roleType, RENEWAL_WINDOW_DAYS],
      what: serviceText('Your {0} accreditation', roleType),
    });
    const feeBps = resolveFeeBps(fee, org);
    const { chargeAmountCents, applicationFeeCents } = priceCharge({
      baseAmountCents: chosen.amount_cents,
      feeBps,
      feePayer: fee.fee_payer,
    });

    const attempt = await insertPaymentOrResume({
      insert: async () => (await pool.query(
        `INSERT INTO payments
            (org_id, fee_definition_id, payer_type, payer_user_id, payer_role_type, subject_type,
             amount_cents, platform_fee_cents, currency, fee_payer, status)
         VALUES ($1, $2, 'official_role', $3, $4, 'official_accreditation', $5, $6, $7, $8, 'pending')
         RETURNING id`,
        [org.id, fee.id, userId, roleType, chargeAmountCents, applicationFeeCents, currency, fee.fee_payer],
      )).rows[0].id,
      findBlocking: async () => (await pool.query(
        `SELECT id, status, stripe_checkout_session FROM payments
          WHERE subject_type = 'official_accreditation'
            AND payer_user_id = $1 AND payer_role_type = $2 AND fee_definition_id = $3
            AND status IN ('pending', 'paid')
          ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 1`,
        [userId, roleType, fee.id],
      )).rows[0],
      alreadyDoneMessage: serviceText('You already have a payment in progress or completed for this accreditation.'),
    });
    if (attempt.resumedUrl) return { url: attempt.resumedUrl, paymentId: attempt.paymentId };
    const paymentId = attempt.paymentId;

    return openCheckoutSession({
      paymentId, currency, chargeAmountCents, applicationFeeCents,
      productName: serviceText('{0} {1} accreditation', org.name, roleType),
      customerEmail: req.user.email,
      metadata: {
        payment_id: paymentId,
        scope: "official_accreditation",
        org_id: org.id,
        user_id: userId,
        role_type: roleType,
      },
      flow: "accreditation",
    });
  }

  // The entrant pays an owed scratch/no-show charge. Unlike the other
  // checkouts the amount is the SNAPSHOT taken at issuance (entry_charges
  // .amount_cents), not a re-resolved price: the debit is fixed when issued.
  // Links the new payment back onto the charge; the webhook marks it paid.
  async function startChargeCheckout({ req, org, charge, fee, onBehalf = false }) {
    const userId = req.user.id;
    const currency = requireCurrency(fee.currency || org.default_currency);
    const feeBps = resolveFeeBps(fee, org);
    const { chargeAmountCents, applicationFeeCents } = priceCharge({
      baseAmountCents: charge.amount_cents,
      feeBps,
      feePayer: fee.fee_payer,
    });

    const attempt = await insertPaymentOrResume({
      insert: async () => (await pool.query(
        // liable_user_id was never set on entry-charge payments, since
        // the entrant was always the payer. Record it now, and stamp
        // subject_user_id when a guardian is settling somebody else's
        // penalty, so the ledger reads "Scratch penalty, Aria Bennett".
        `INSERT INTO payments
            (org_id, fee_definition_id, payer_user_id, liable_user_id, subject_user_id,
             subject_type, event_id,
             amount_cents, platform_fee_cents, currency, fee_payer, entry_charge_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'pending')
         RETURNING id`,
        [
          org.id, fee.id, userId, charge.entrant_user_id,
          onBehalf ? charge.entrant_user_id : null,
          charge.kind, charge.event_id,
          chargeAmountCents, applicationFeeCents, currency, fee.fee_payer, charge.id,
        ],
      )).rows[0].id,
      findBlocking: async () => (await pool.query(
        `SELECT id, status, stripe_checkout_session, payer_user_id FROM payments
          WHERE entry_charge_id = $1 AND status IN ('pending', 'paid')
          ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 1`,
        [charge.id],
      )).rows[0],
      actingUserId: userId,
      alreadyDoneMessage: serviceText('There is already a payment in progress or completed for this charge.'),
    });
    if (attempt.resumedUrl) return { url: attempt.resumedUrl, paymentId: attempt.paymentId };
    const paymentId = attempt.paymentId;

    return openCheckoutSession({
      paymentId, currency, chargeAmountCents, applicationFeeCents,
      productName: `${penaltyLabel(charge.kind)} — ${org.name}`,
      customerEmail: req.user.email,
      metadata: {
        payment_id: paymentId,
        scope: charge.kind,
        org_id: org.id,
        user_id: userId,
        event_id: charge.event_id,
        entry_charge_id: charge.id,
      },
      flow: "charges",
      // Link the payment onto the charge so the webhook can settle it.
      afterStamp: () => pool.query("UPDATE entry_charges SET payment_id = $1 WHERE id = $2", [paymentId, charge.id]),
    });
  }

  // A signed-in supporter donates a chosen amount to the federation. The
  // amount is buyer-picked (a preset or custom), not a fixed fee_price, so
  // this doesn't resolve a price. No one-live guard here, repeat donations
  // are fine.
  async function startDonationCheckout({ req, org, fee, amountCents }) {
    const userId = req.user.id;
    const currency = requireCurrency(fee.currency || org.default_currency);
    const feeBps = resolveFeeBps(fee, org);
    const { chargeAmountCents, applicationFeeCents } = priceCharge({
      baseAmountCents: amountCents,
      feeBps,
      feePayer: fee.fee_payer,
    });
    const ins = await pool.query(
      `INSERT INTO payments
          (org_id, fee_definition_id, payer_user_id, subject_type,
           amount_cents, platform_fee_cents, currency, fee_payer, status)
       VALUES ($1, $2, $3, 'donation', $4, $5, $6, $7, 'pending')
       RETURNING id`,
      [org.id, fee.id, userId, chargeAmountCents, applicationFeeCents, currency, fee.fee_payer],
    );
    const paymentId = ins.rows[0].id;
    return openCheckoutSession({
      paymentId, currency, chargeAmountCents, applicationFeeCents,
      productName: serviceText('Donation to {0}', org.name),
      customerEmail: req.user.email,
      metadata: { payment_id: paymentId, scope: "donation", org_id: org.id, user_id: userId },
      flow: "donation",
    });
  }

  // The fined person pays their own fine (payer_user_id = liable_user_id).
  // The amount is fixed on the fine row (referee-set), not a fee_price, and
  // fines carry no fee_definition. One-live guard is per-fine (fine_id).
  async function startFineCheckout({ req, org, fine, onBehalf = false }) {
    const userId = req.user.id;
    const currency = requireCurrency(fine.currency || org.default_currency);
    const feeBps = org.platform_fee_bps;
    const { chargeAmountCents, applicationFeeCents } = priceCharge({
      baseAmountCents: fine.amount_cents,
      feeBps,
      feePayer: "absorb",
    });
    const attempt = await insertPaymentOrResume({
      insert: async () => (await pool.query(
        // payer and liable used to be the same person by construction.
        // A guardian settling a dependent's fine splits them: the money
        // comes from the guardian, the debt was the dependent's.
        `INSERT INTO payments
            (org_id, payer_user_id, liable_user_id, subject_user_id, subject_type,
             amount_cents, platform_fee_cents, currency, fee_payer, fine_id, status)
         VALUES ($1, $2, $3, $4, 'fine', $5, $6, $7, 'absorb', $8, 'pending')
         RETURNING id`,
        [
          org.id, userId, fine.liable_user_id,
          onBehalf ? fine.liable_user_id : null,
          chargeAmountCents, applicationFeeCents, currency, fine.id,
        ],
      )).rows[0].id,
      findBlocking: async () => (await pool.query(
        `SELECT id, status, stripe_checkout_session, payer_user_id FROM payments
          WHERE fine_id = $1 AND status IN ('pending', 'paid')
          ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 1`,
        [fine.id],
      )).rows[0],
      actingUserId: userId,
      alreadyDoneMessage: serviceText('There is already a payment in progress or completed for this fine.'),
    });
    if (attempt.resumedUrl) return { url: attempt.resumedUrl, paymentId: attempt.paymentId };
    const paymentId = attempt.paymentId;
    return openCheckoutSession({
      paymentId, currency, chargeAmountCents, applicationFeeCents,
      productName: `Fine — ${org.name}`,
      customerEmail: req.user.email,
      metadata: { payment_id: paymentId, scope: "fine", org_id: org.id, user_id: userId, fine_id: fine.id },
      flow: "charges",
      afterStamp: () => pool.query("UPDATE fines SET payment_id = $1 WHERE id = $2", [paymentId, fine.id]),
    });
  }

  // ---- Payout setup (platform is merchant of record) --------------
  // The platform collects on its own account; federations and clubs get
  // paid by Connect transfer to a receive-only Stripe account they set up
  // once through hosted onboarding (bank details stay at Stripe). The
  // balance owed = net (amount - the platform fee) of their paid payments,
  // minus what's already been withdrawn.

  // Payout status + balance owed for a federation. Refreshes the cached
  // Connect readiness flag from Stripe so the UI reflects onboarding
  // completion without waiting on a webhook.
  router.get("/api/orgs/:id/payments/status", requireOrgRole(["org_admin"]), async (req, res) => {
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    try {
      const org = (await pool.query(
        `SELECT stripe_account_id, stripe_payouts_enabled, default_currency,
                auto_withdraw_enabled, auto_withdraw_min_cents
           FROM organisations WHERE id = $1`,
        [orgId],
      )).rows[0];
      if (!org) return res.status(404).json({ error: serviceText('Organisation not found') });
      let payoutsReady = !!org.stripe_payouts_enabled;
      if (payments.enabled && org.stripe_account_id) {
        try {
          const st = await payments.retrieveAccountStatus({ accountId: org.stripe_account_id });
          payoutsReady = st.payoutsEnabled;
          if (st.payoutsEnabled !== org.stripe_payouts_enabled) {
            await pool.query("UPDATE organisations SET stripe_payouts_enabled = $2 WHERE id = $1", [orgId, st.payoutsEnabled]);
          }
        } catch (e) {
          logger.warn({ err: e.message, org: orgId }, "[payments] account status refresh failed");
        }
      }
      const base = {
        connected: !!org.stripe_account_id,
        payouts_ready: payoutsReady,
        currency: org.default_currency || null,
        auto_withdraw_enabled: !!org.auto_withdraw_enabled,
        auto_withdraw_min_cents: org.auto_withdraw_min_cents ?? null,
      };
      if (!payments.enabled) return res.json({ enabled: false, ...base, balances: [], balance_cents: 0 });
      const balances = await orgBalancesByCurrency(orgId);
      const primary = balances[0] || null;
      return res.json({
        enabled: true,
        ...base,
        balances,
        balance_cents: primary ? primary.cents : 0,
        currency: primary ? primary.currency : base.currency,
      });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] payout status failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Status check failed') });
    }
  });

  // Federation starts (or resumes) Stripe-hosted payout onboarding. Creates
  // a recipient connected account on first call, then returns a fresh
  // onboarding link. Bank details live at Stripe, never in our DB.
  router.post("/api/orgs/:id/connect/onboard", requireOrgRole(["org_admin"]), async (req, res) => {
    if (!ensurePayments(res)) return;
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    try {
      const org = (await pool.query(
        "SELECT id, name, stripe_account_id, default_currency, country_code FROM organisations WHERE id = $1",
        [orgId],
      )).rows[0];
      if (!org) return res.status(404).json({ error: serviceText('Organisation not found') });
      let accountId = org.stripe_account_id;
      if (!accountId) {
        const country = toAlpha2(org.country_code);
        if (!country) {
          return res.status(409).json({
            error: serviceText('Set your federation\'s country before setting up payouts. Stripe opens the payout account in that country, and it can\'t be changed afterwards.'),
          });
        }
        // Stripe requires a contact email on the recipient account. The JWT
        // doesn't carry email, so fetch the acting admin's; the recipient
        // can change it during onboarding anyway.
        const contactEmail = (await pool.query("SELECT email FROM users WHERE id = $1", [req.user.id])).rows[0]?.email
          || process.env.PLATFORM_OPS_EMAIL || process.env.EMAIL_FROM;
        const acct = await payments.createRecipientAccount({
          country, email: contactEmail, name: org.name, currency: org.default_currency,
        });
        accountId = acct.id;
        await pool.query(
          "UPDATE organisations SET stripe_account_id = $2, stripe_account_country = $3 WHERE id = $1",
          [orgId, accountId, country],
        );
        recordAudit(pool, {
          ...auditFromReq(req), org_id: orgId, entity_type: "org", entity_id: orgId,
          action: "connect.account_created", metadata: { account_id: accountId, country },
        }).catch(() => {});
      }
      const url = await payments.createOnboardingLink({
        accountId,
        returnUrl: `${APP_BASE_URL}/payments?onboarding=complete`,
        refreshUrl: `${APP_BASE_URL}/payments?onboarding=refresh`,
      });
      return res.json({ url });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] org onboarding failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Could not start payout onboarding.') });
    }
  });

  // Federation saves its automatic-withdrawal preference. Savable any time
  // (even in coming-soon mode) so it's ready when payments go live, since
  // the auto-payout job reads these columns then. A threshold (minor units)
  // is required when enabled.
  router.put("/api/orgs/:id/withdrawal-settings", requireOrgRole(["org_admin"]), async (req, res) => {
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    const body = req.body || {};
    const enabled = body.auto_withdraw_enabled === true;
    let minCents = null;
    if (enabled) {
      minCents = Math.floor(Number(body.auto_withdraw_min_cents));
      if (!Number.isFinite(minCents) || minCents < 100) {
        return res.status(400).json({ error: serviceText('Set an automatic-withdrawal threshold of at least 1.00.') });
      }
      if (minCents > 100000000) {
        return res.status(400).json({ error: serviceText('That threshold is too large.') });
      }
    }
    try {
      await pool.query(
        "UPDATE organisations SET auto_withdraw_enabled = $1, auto_withdraw_min_cents = $2 WHERE id = $3",
        [enabled, minCents, orgId],
      );
      recordAudit(pool, {
        ...auditFromReq(req), org_id: orgId,
        entity_type: "org", entity_id: orgId,
        action: "withdrawal_settings.updated",
        metadata: { auto_withdraw_enabled: enabled, auto_withdraw_min_cents: minCents },
      }).catch(() => {});
      return res.json({ ok: true, auto_withdraw_enabled: enabled, auto_withdraw_min_cents: minCents });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] save withdrawal settings failed");
      return res.status(500).json({ error: serviceText('Failed to save withdrawal settings.') });
    }
  });

  // Federation's withdrawal (payout) history, most recent first.
  router.get("/api/orgs/:id/withdrawals", requireOrgRole(["org_admin"]), async (req, res) => {
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    try {
      const r = await pool.query(
        `SELECT id, amount_cents, currency, status, note, created_at, paid_at
           FROM payouts WHERE org_id = $1 ORDER BY created_at DESC LIMIT 100`,
        [orgId],
      );
      return res.json(r.rows);
    } catch (err) {
      logger.error({ err: err.message }, "[payments] list withdrawals failed");
      return res.status(500).json({ error: serviceText('Failed to load withdrawals.') });
    }
  });

  // Federation withdraws its owed balance. lib/payout-ledger locks the org
  // row so two concurrent requests can't over-withdraw, books one pending
  // payout PER CURRENCY, then fires the real Stripe transfer to the org's
  // recipient account: success settles to 'paid', a refusal from Stripe to
  // 'failed' (balance auto-restores), and an uncertain outcome stays
  // 'pending' for the auto-withdraw sweep to settle under the same id (see
  // lib/payout-ledger executePayouts). No operator step, no bank details.
  router.post("/api/orgs/:id/withdrawals", requireOrgRole(["org_admin"]), async (req, res) => {
    if (!ensurePayments(res)) return;
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    try {
      const note = ((req.body || {}).note || "").toString().trim().slice(0, 200) || null;
      const { payouts, accountId } = await ledger.createWithdrawal(pool, { orgId, note });
      const settled = await ledger.executePayouts(pool, payments, payouts, accountId, { logger });
      recordAudit(pool, {
        ...auditFromReq(req), org_id: orgId,
        entity_type: "payout", entity_id: settled[0]?.id || null,
        action: "payout.executed",
        metadata: { payouts: settled.map((p) => ({ id: p.id, amount_cents: p.amount_cents, currency: p.currency, status: p.status })) },
      }).catch(() => {});
      email?.sendPayoutFailedEmail({ orgId, payouts: settled });
      return res.status(201).json(settled);
    } catch (err) {
      logger.error({ err: err.message }, "[payments] withdrawal request failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Withdrawal failed.') });
    }
  });

  // ---- Payout monitoring (platform operator only) -----------------
  // Payouts are now fulfilled automatically by Stripe Connect transfers, so
  // there's no manual bank-transfer or mark-paid step. This read-only queue
  // lets the operator watch the flow across every federation + club and spot
  // any 'failed' payouts (which restore the recipient's balance for retry).
  router.get("/api/admin/payouts", requireSystemAdmin, async (req, res) => {
    const status = ["pending", "paid", "failed"].includes(req.query.status) ? req.query.status : "paid";
    try {
      const rows = (await pool.query(
        `SELECT p.id, p.amount_cents, p.currency, p.status, p.note, p.created_at, p.paid_at,
                p.org_id, p.club_id, p.stripe_transfer_id,
                COALESCE(o.name, c.name) AS recipient_name,
                CASE WHEN p.org_id IS NOT NULL THEN 'org' ELSE 'club' END AS recipient_type,
                COALESCE(o.stripe_account_id, c.stripe_account_id) AS stripe_account_id
           FROM payouts p
           LEFT JOIN organisations o ON o.id = p.org_id
           LEFT JOIN clubs c ON c.id = p.club_id
          WHERE p.status = $1
          ORDER BY p.created_at DESC
          LIMIT 200`,
        [status],
      )).rows;
      return res.json({ payouts: rows });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] admin list payouts failed");
      return res.status(500).json({ error: serviceText('Failed to list payouts.') });
    }
  });

  // ---- Fee configuration ------------------------------------------

  // Federation sets/updates the entry fee for one event.
  router.put("/api/events/:id/fee", requireEventManager(), async (req, res) => {
    if (!ensurePayments(res)) return;
    const eventId = req.params.id;
    const orgId = req.event.org_id; // stashed by requireEventManager
    const body = req.body || {};
    if (!requirePrices(body, res)) return;
    const v = validatePrices(body.prices);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      const discipline = body.discipline ? String(body.discipline).slice(0, 40) : null;
      const feeId = await upsertFee({
        orgId,
        scope: "event_entry",
        eventId,
        discipline,
        name: discipline ? serviceText('Entry fee ({0})', discipline) : serviceText('Entry fee'),
        body,
        cleanPrices: v.prices,
      });
      return res.json({ id: feeId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] set event fee failed");
      return res.status(500).json({ error: serviceText('Failed to save the entry fee.') });
    }
  });

  // Federation sets/updates its membership fee.
  router.put("/api/orgs/:id/membership-fee", requireOrgRole(["org_admin"]), async (req, res) => {
    if (!ensurePayments(res)) return;
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    const body = req.body || {};
    if (!requirePrices(body, res)) return;
    const v = validatePrices(body.prices);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      const tier = body.tier ? String(body.tier).slice(0, 40) : null;
      const feeId = await upsertFee({
        orgId,
        scope: "membership",
        tier,
        name: body.name || (tier ? serviceText('Membership ({0})', tier) : "Membership"),
        body,
        cleanPrices: v.prices,
      });
      return res.json({ id: feeId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] set membership fee failed");
      return res.status(500).json({ error: serviceText('Failed to save the membership fee.') });
    }
  });

  // What will entry to this event cost the caller right now?
  router.get("/api/events/:id/fee", optionalAuth, async (req, res) => {
    const eventId = req.params.id;
    try {
      const ev = await pool.query("SELECT org_id FROM events WHERE id = $1", [eventId]);
      if (!ev.rows.length) return res.status(404).json({ error: serviceText('Event not found') });
      const orgId = ev.rows[0].org_id;
      const discipline = req.query.discipline || null;
      const feeRes = await pool.query(
        `SELECT * FROM fee_definitions
          WHERE event_id = $1 AND scope = 'event_entry' AND active
            AND discipline IS NOT DISTINCT FROM $2 LIMIT 1`,
        [eventId, discipline],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      const def = feeRes.rows[0];
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [def.id])).rows;
      // Priced and checked for the diver the card is about (a guardian's
      // dependent, or the caller), the same person startCheckout prices.
      const beneficiary = await readBeneficiary(req);
      const member = await isActiveMember(pool, orgId, beneficiary);
      const chosen = resolvePrice(prices, { isMember: member });
      const org = await loadOrg(orgId);
      // "Submit, then pay": the dive-list entry exists independently; an
      // entry is confirmed once a paid payment exists for this diver,
      // whoever paid it (a guardian's row has the diver as subject).
      const alreadyPaid = beneficiary
        ? (await pool.query(
            `SELECT 1 FROM payments
              WHERE event_id = $1 AND COALESCE(subject_user_id, payer_user_id) = $2
                AND subject_type = 'event_entry' AND status = 'paid' LIMIT 1`,
            [eventId, beneficiary],
          )).rows.length > 0
        : false;
      const late = await resolveLateFee(pool, eventId);
      const baseCents = chosen ? chosen.amount_cents : 0;
      return res.json({
        fee: {
          currency: def.currency || org?.default_currency || null,
          fee_payer: def.fee_payer,
          refund_policy: def.refund_policy,
          is_member: member,
          already_paid: alreadyPaid,
          price: chosen ? { amount_cents: chosen.amount_cents, label: chosen.label } : null,
          late_fee: late
            ? { surcharge_cents: late.surchargeCents, applies: late.applies, trigger: late.trigger }
            : null,
          total_cents: baseCents + (late && late.applies ? late.surchargeCents : 0),
          payer_total_cents: chosen
            ? payerTotalCents(def, org, baseCents + (late && late.applies ? late.surchargeCents : 0))
            : null,
        },
        payments_enabled: payments.enabled,
      });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      logger.error({ err: err.message }, "[payments] read event fee failed");
      return res.status(500).json({ error: serviceText('Failed to read the entry fee.') });
    }
  });

  // Full entry-fee config (all variants) for the manager's editor.
  router.get("/api/events/:id/fee/config", requireEventManager(), async (req, res) => {
    try {
      const feeRes = await pool.query(
        `SELECT * FROM fee_definitions
          WHERE event_id = $1 AND scope = 'event_entry' AND active
            AND discipline IS NOT DISTINCT FROM $2 LIMIT 1`,
        [req.params.id, req.query.discipline || null],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      return res.json({ fee: await feeConfigResponse(pool, feeRes.rows[0]), payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read event fee config failed");
      return res.status(500).json({ error: serviceText('Failed to read the entry fee.') });
    }
  });

  // ---- Late-entry surcharge ---------------------------------------
  // A flat surcharge added to the entry fee once the chosen trigger moment
  // (entries close / dive list locks) has passed. Configured per event by
  // the event manager, alongside the base entry fee.

  router.put("/api/events/:id/late-fee", requireEventManager(), async (req, res) => {
    if (!ensurePayments(res)) return;
    const eventId = req.params.id;
    const orgId = req.event.org_id; // stashed by requireEventManager
    const body = req.body || {};
    if (!["entries_close_at", "dive_list_locks_at"].includes(body.late_fee_trigger)) {
      return res.status(400).json({ error: serviceText('A valid late_fee_trigger is required.') });
    }
    if (!requirePrices(body, res)) return;
    const v = validatePrices(body.prices, { flat: true });
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      // A late fee is a single FLAT surcharge whose timing is governed by
      // the trigger, NOT by audience tiers or price windows. Force the
      // stored variant to audience 'all' with no window so it can never be
      // silently suppressed at resolve time (resolveLateFee resolves with
      // isMember:false at now, so a 'member'/windowed variant would vanish
      // and the diver would dodge the surcharge).
      // Keep the surcharge in the SAME currency as the base entry fee, they
      // get summed into one charge at checkout. Inherit it when a base fee
      // exists so the two can never diverge.
      const baseCurrency = (await pool.query(
        "SELECT currency FROM fee_definitions WHERE event_id = $1 AND scope = 'event_entry' AND active LIMIT 1",
        [eventId],
      )).rows[0]?.currency;
      const feeBody = baseCurrency ? { ...body, currency: baseCurrency } : body;
      const feeId = await upsertFee({
        orgId,
        scope: "late_entry",
        eventId,
        name: serviceText('Late entry fee'),
        body: feeBody,
        cleanPrices: v.prices,
      });
      return res.json({ id: feeId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] set late fee failed");
      return res.status(500).json({ error: serviceText('Failed to save the late entry fee.') });
    }
  });

  // Full late-fee config (all variants + trigger) for the manager's editor.
  router.get("/api/events/:id/late-fee/config", requireEventManager(), async (req, res) => {
    try {
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE event_id = $1 AND scope = 'late_entry' AND active LIMIT 1",
        [req.params.id],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      return res.json({ fee: await feeConfigResponse(pool, feeRes.rows[0]), payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read late fee config failed");
      return res.status(500).json({ error: serviceText('Failed to read the late entry fee.') });
    }
  });

  // ---- Scratch / no-show penalty fees -----------------------------
  // Per-event flat penalties an admin can issue against an entrant who
  // withdraws (scratch) or doesn't show (no_show). Configured here; issued +
  // collected via the entry-charges endpoints below.

  router.put("/api/events/:id/penalty-fee", requireEventManager(), async (req, res) => {
    if (!ensurePayments(res)) return;
    const eventId = req.params.id;
    const orgId = req.event.org_id; // stashed by requireEventManager
    const body = req.body || {};
    if (!PENALTY_KINDS.includes(body.kind)) {
      return res.status(400).json({ error: serviceText('A valid penalty kind is required.') });
    }
    if (!requirePrices(body, res)) return;
    const v = validatePrices(body.prices, { flat: true });
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      // Flat penalty (audience 'all', no window). Like late fees, a
      // member/windowed variant would silently vanish at resolve time.
      const feeId = await upsertFee({
        orgId,
        scope: body.kind,
        eventId,
        name: penaltyLabel(body.kind),
        body,
        cleanPrices: v.prices,
      });
      return res.json({ id: feeId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] set penalty fee failed");
      return res.status(500).json({ error: serviceText('Failed to save the penalty fee.') });
    }
  });

  // Full penalty-fee config (all variants) for the manager's editor.
  router.get("/api/events/:id/penalty-fee", requireEventManager(), async (req, res) => {
    if (!PENALTY_KINDS.includes(req.query.kind)) {
      return res.status(400).json({ error: serviceText('A valid penalty kind is required.') });
    }
    try {
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE event_id = $1 AND scope = $2 AND active LIMIT 1",
        [req.params.id, req.query.kind],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      return res.json({ fee: await feeConfigResponse(pool, feeRes.rows[0]), payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read penalty fee config failed");
      return res.status(500).json({ error: serviceText('Failed to read the penalty fee.') });
    }
  });

  // ---- Meet-level registration fees -------------------------------
  // Enter the whole meet (any events), optionally priced per discipline.
  // requireMeetEditor is role+TOTP only, so each handler also checks the
  // meet belongs to the caller's org (sysadmin bypasses via ownsOrg).

  router.put("/api/meets/:id/fees", requireMeetEditor, async (req, res) => {
    if (!ensurePayments(res)) return;
    const meetId = req.params.id;
    try {
      const orgId = await loadOwnedMeet(req, res, meetId);
      if (!orgId) return;
      const body = req.body || {};
      if (!requirePrices(body, res)) return;
      const v = validatePrices(body.prices);
      if (v.error) return res.status(400).json({ error: v.error });
      const discipline = body.discipline ? String(body.discipline).slice(0, 40) : null;
      const feeId = await upsertFee({
        orgId, scope: "event_entry", meetId, discipline,
        name: discipline ? serviceText('Meet registration ({0})', discipline) : serviceText('Meet registration'),
        body, cleanPrices: v.prices,
      });
      return res.json({ id: feeId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] set meet fee failed");
      return res.status(500).json({ error: serviceText('Failed to save the meet registration fee.') });
    }
  });

  // Full meet-fee config (all variants) for the manager's editor.
  router.get("/api/meets/:id/fees/config", requireMeetEditor, async (req, res) => {
    const meetId = req.params.id;
    try {
      if (!(await loadOwnedMeet(req, res, meetId))) return;
      const feeRes = await pool.query(
        `SELECT * FROM fee_definitions
          WHERE meet_id = $1 AND scope = 'event_entry' AND active
            AND discipline IS NOT DISTINCT FROM $2 LIMIT 1`,
        [meetId, req.query.discipline || null],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      return res.json({ fee: await feeConfigResponse(pool, feeRes.rows[0]), payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read meet fee config failed");
      return res.status(500).json({ error: serviceText('Failed to read the meet fee.') });
    }
  });

  // Diver-facing: what would registering for this meet cost me?
  router.get("/api/meets/:id/fees", optionalAuth, async (req, res) => {
    const meetId = req.params.id;
    try {
      const m = await pool.query("SELECT org_id FROM meets WHERE id = $1", [meetId]);
      if (!m.rows.length) return res.status(404).json({ error: serviceText('Meet not found') });
      const orgId = m.rows[0].org_id;
      const discipline = req.query.discipline || null;
      const feeRes = await pool.query(
        `SELECT * FROM fee_definitions
          WHERE meet_id = $1 AND scope = 'event_entry' AND active
            AND discipline IS NOT DISTINCT FROM $2 LIMIT 1`,
        [meetId, discipline],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      const def = feeRes.rows[0];
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [def.id])).rows;
      const beneficiary = await readBeneficiary(req);
      const member = await isActiveMember(pool, orgId, beneficiary);
      const chosen = resolvePrice(prices, { isMember: member });
      const org = await loadOrg(orgId);
      const alreadyPaid = beneficiary
        ? (await pool.query(
            `SELECT 1 FROM payments
              WHERE meet_id = $1 AND COALESCE(subject_user_id, payer_user_id) = $2
                AND subject_type = 'event_entry' AND status = 'paid' LIMIT 1`,
            [meetId, beneficiary],
          )).rows.length > 0
        : false;
      return res.json({
        fee: {
          currency: def.currency || org?.default_currency || null,
          discipline: def.discipline,
          is_member: member,
          already_paid: alreadyPaid,
          price: chosen ? { amount_cents: chosen.amount_cents, label: chosen.label } : null,
          payer_total_cents: chosen ? payerTotalCents(def, org, chosen.amount_cents) : null,
        },
        payments_enabled: payments.enabled,
      });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      logger.error({ err: err.message }, "[payments] read meet fee failed");
      return res.status(500).json({ error: serviceText('Failed to read the meet fee.') });
    }
  });

  // A diver pays the meet-level registration fee (optionally per-discipline).
  // Mirrors POST /api/events/:id/checkout; the payment carries meet_id (no
  // event_id) and idx_payments_one_live_meet_entry guards the slot. The
  // control-room roster counts a paid meet registration as covering every
  // event of the meet. The fee could be CONFIGURED and DISPLAYED since PR
  // #83, but no endpoint existed to actually pay it, so the UI just showed
  // a permanently disabled Pay button.
  router.post("/api/meets/:id/checkout", verifyToken, async (req, res) => {
    if (!ensurePayments(res)) return;
    const meetId = req.params.id;
    try {
      const subjectUserId = await validateGuardian(req, req.body?.subject_user_id);
      const m = await pool.query("SELECT id, name, org_id FROM meets WHERE id = $1", [meetId]);
      if (!m.rows.length) return res.status(404).json({ error: serviceText('Meet not found') });
      const orgId = m.rows[0].org_id;
      const org = await loadOrg(orgId);
      const discipline = (req.body && req.body.discipline) ? String(req.body.discipline).slice(0, 40) : null;
      const feeRes = await pool.query(
        `SELECT * FROM fee_definitions
          WHERE meet_id = $1 AND scope = 'event_entry' AND active
            AND discipline IS NOT DISTINCT FROM $2 LIMIT 1`,
        [meetId, discipline],
      );
      if (!feeRes.rows.length) return res.status(409).json({ error: serviceText('No registration fee is set for this meet.') });
      const fee = feeRes.rows[0];
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [fee.id])).rows;

      const { url, paymentId } = await startCheckout({
        req, org, fee, prices,
        subjectType: "event_entry",
        eventId: null,
        meetId,
        subjectUserId,
        productName: discipline
          ? serviceText('Meet registration ({0}) — {1}', discipline, m.rows[0].name)
          : serviceText('Meet registration — {0}', m.rows[0].name),
        successUrl: `${APP_BASE_URL}/payments/return?status=paid&flow=meet`,
        cancelUrl: `${APP_BASE_URL}/payments/return?status=canceled&flow=meet`,
      });
      return res.json({ url, payment_id: paymentId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] meet registration checkout failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Checkout failed') });
    }
  });

  // ---- Meet access (spectator ticket / livestream / programme) -----
  // Meet-level purchases a signed-in buyer makes. Federation sets a flat
  // price per kind; the buyer pays the federation. One purchase per buyer
  // per meet per kind (multi-quantity is a later feature). NOTE: requires a
  // signed-in buyer, anonymous/guest checkout would need a new payer type.

  // Federation sets/updates a meet access fee for one kind.
  router.put("/api/meets/:id/access-fee", requireMeetEditor, async (req, res) => {
    if (!ensurePayments(res)) return;
    const meetId = req.params.id;
    const body = req.body || {};
    if (!ACCESS_KINDS.includes(body.kind)) {
      return res.status(400).json({ error: serviceText('A valid access kind is required.') });
    }
    try {
      const orgId = await loadOwnedMeet(req, res, meetId);
      if (!orgId) return;
      if (!requirePrices(body, res)) return;
      const v = validatePrices(body.prices, { flat: true });
      if (v.error) return res.status(400).json({ error: v.error });
      // Flat price (audience 'all', no window): access isn't member-tiered.
      const feeId = await upsertFee({
        orgId, scope: body.kind, meetId,
        name: `${ACCESS_LABELS[body.kind]} (meet)`,
        body, cleanPrices: v.prices,
      });
      return res.json({ id: feeId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] set meet access fee failed");
      return res.status(500).json({ error: serviceText('Failed to save the access fee.') });
    }
  });

  // Full access-fee config (all variants) for the manager's editor.
  router.get("/api/meets/:id/access-fee", requireMeetEditor, async (req, res) => {
    const meetId = req.params.id;
    if (!ACCESS_KINDS.includes(req.query.kind)) {
      return res.status(400).json({ error: serviceText('A valid access kind is required.') });
    }
    try {
      if (!(await loadOwnedMeet(req, res, meetId))) return;
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE meet_id = $1 AND scope = $2 AND active LIMIT 1",
        [meetId, req.query.kind],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      return res.json({ fee: await feeConfigResponse(pool, feeRes.rows[0]), payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read meet access config failed");
      return res.status(500).json({ error: serviceText('Failed to read the access fee.') });
    }
  });

  // Buyer-facing: what does this meet access cost, and have I already bought it?
  router.get("/api/meets/:id/access", optionalAuth, async (req, res) => {
    const meetId = req.params.id;
    if (!ACCESS_KINDS.includes(req.query.kind)) {
      return res.status(400).json({ error: serviceText('A valid access kind is required.') });
    }
    try {
      const m = await pool.query("SELECT org_id FROM meets WHERE id = $1", [meetId]);
      if (!m.rows.length) return res.status(404).json({ error: serviceText('Meet not found') });
      const orgId = m.rows[0].org_id;
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE meet_id = $1 AND scope = $2 AND active LIMIT 1",
        [meetId, req.query.kind],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      const def = feeRes.rows[0];
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [def.id])).rows;
      const chosen = resolvePrice(prices, { isMember: false });
      const org = await loadOrg(orgId);
      const beneficiary = await readBeneficiary(req);
      const alreadyPaid = beneficiary
        ? (await pool.query(
            `SELECT 1 FROM payments
              WHERE meet_id = $1 AND COALESCE(subject_user_id, payer_user_id) = $2
                AND subject_type = $3 AND status = 'paid' LIMIT 1`,
            [meetId, beneficiary, req.query.kind],
          )).rows.length > 0
        : false;
      return res.json({
        fee: {
          kind: req.query.kind,
          currency: def.currency || org?.default_currency || null,
          already_paid: alreadyPaid,
          price: chosen ? { amount_cents: chosen.amount_cents, label: chosen.label } : null,
          payer_total_cents: chosen ? payerTotalCents(def, org, chosen.amount_cents) : null,
        },
        payments_enabled: payments.enabled,
      });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      logger.error({ err: err.message }, "[payments] read meet access failed");
      return res.status(500).json({ error: serviceText('Failed to read the access fee.') });
    }
  });

  // A signed-in buyer purchases meet access (ticket / stream / programme).
  router.post("/api/meets/:id/access/checkout", verifyToken, async (req, res) => {
    if (!ensurePayments(res)) return;
    const meetId = req.params.id;
    const kind = (req.query && req.query.kind) || (req.body && req.body.kind);
    if (!ACCESS_KINDS.includes(kind)) {
      return res.status(400).json({ error: serviceText('A valid access kind is required.') });
    }
    try {
      const subjectUserId = await validateGuardian(req, req.body?.subject_user_id);
      const m = await pool.query("SELECT id, name, org_id FROM meets WHERE id = $1", [meetId]);
      if (!m.rows.length) return res.status(404).json({ error: serviceText('Meet not found') });
      const orgId = m.rows[0].org_id;
      const org = await loadOrg(orgId);
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE meet_id = $1 AND scope = $2 AND active LIMIT 1",
        [meetId, kind],
      );
      if (!feeRes.rows.length) return res.status(409).json({ error: serviceText('No {0} is on sale for this meet.', ACCESS_LABELS[kind].toLowerCase()) });
      const fee = feeRes.rows[0];
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [fee.id])).rows;

      const { url, paymentId } = await startCheckout({
        req,
        org,
        fee,
        prices,
        subjectType: kind,
        meetId,
        subjectUserId,
        productName: `${ACCESS_LABELS[kind]} — ${m.rows[0].name}`,
        successUrl: `${APP_BASE_URL}/payments/return?status=paid&flow=meet`,
        cancelUrl: `${APP_BASE_URL}/payments/return?status=canceled&flow=meet`,
      });
      return res.json({ url, payment_id: paymentId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] meet access checkout failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Checkout failed') });
    }
  });

  // ---- Meet bundle (discounted whole-meet package) ----------------
  // A federation offers a discounted price to enter a chosen SET of the
  // meet's events at once. On payment the webhook expands the bundle into a
  // paid event_entry for each included event, so the diver counts as entered.

  // Federation sets the bundle price + which events it covers.
  router.put("/api/meets/:id/bundle", requireMeetEditor, async (req, res) => {
    if (!ensurePayments(res)) return;
    const meetId = req.params.id;
    const body = req.body || {};
    if (!Array.isArray(body.event_ids) || !body.event_ids.length) {
      return res.status(400).json({ error: serviceText('Select at least one event for the bundle.') });
    }
    if (!requirePrices(body, res)) return;
    try {
      const orgId = await loadOwnedMeet(req, res, meetId);
      if (!orgId) return;
      // Only events that actually belong to this meet can be bundled.
      const validEvents = (await pool.query(
        "SELECT id FROM events WHERE meet_id = $1 AND id = ANY($2::uuid[])",
        [meetId, body.event_ids],
      )).rows.map((r) => r.id);
      if (!validEvents.length) return res.status(400).json({ error: serviceText('None of those events belong to this meet.') });
      const v = validatePrices(body.prices, { flat: true });
      if (v.error) return res.status(400).json({ error: v.error });
      const feeId = await upsertFee({
        orgId, scope: "meet_bundle", meetId,
        name: serviceText('Meet bundle'), body, cleanPrices: v.prices,
      });
      // Replace the bundle's event set atomically.
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM meet_bundle_items WHERE fee_definition_id = $1", [feeId]);
        for (const evId of validEvents) {
          await client.query(
            "INSERT INTO meet_bundle_items (fee_definition_id, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            [feeId, evId],
          );
        }
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
      return res.json({ id: feeId, event_ids: validEvents });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] set meet bundle failed");
      return res.status(500).json({ error: serviceText('Failed to save the meet bundle.') });
    }
  });

  // Full bundle config (price + selected event ids) for the manager's editor.
  router.get("/api/meets/:id/bundle/config", requireMeetEditor, async (req, res) => {
    const meetId = req.params.id;
    try {
      if (!(await loadOwnedMeet(req, res, meetId))) return;
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE meet_id = $1 AND scope = 'meet_bundle' AND active LIMIT 1",
        [meetId],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, event_ids: [], payments_enabled: payments.enabled });
      const eventIds = (await pool.query(
        "SELECT event_id FROM meet_bundle_items WHERE fee_definition_id = $1",
        [feeRes.rows[0].id],
      )).rows.map((r) => r.event_id);
      return res.json({
        fee: await feeConfigResponse(pool, feeRes.rows[0]),
        event_ids: eventIds,
        payments_enabled: payments.enabled,
      });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read bundle config failed");
      return res.status(500).json({ error: serviceText('Failed to read the meet bundle.') });
    }
  });

  // Buyer-facing: bundle price + the events it covers + already-bought flag.
  router.get("/api/meets/:id/bundle", optionalAuth, async (req, res) => {
    const meetId = req.params.id;
    try {
      const m = await pool.query("SELECT org_id FROM meets WHERE id = $1", [meetId]);
      if (!m.rows.length) return res.status(404).json({ error: serviceText('Meet not found') });
      const orgId = m.rows[0].org_id;
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE meet_id = $1 AND scope = 'meet_bundle' AND active LIMIT 1",
        [meetId],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      const def = feeRes.rows[0];
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [def.id])).rows;
      const chosen = resolvePrice(prices, { isMember: false });
      const events = (await pool.query(
        `SELECT e.id, e.name FROM meet_bundle_items mbi
           JOIN events e ON e.id = mbi.event_id
          WHERE mbi.fee_definition_id = $1
          ORDER BY e.name`,
        [def.id],
      )).rows;
      // A bundle with no events (half-configured) reads as no bundle, so the
      // public card hides itself rather than offering an empty purchase.
      if (!events.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      const org = await loadOrg(orgId);
      const beneficiary = await readBeneficiary(req);
      const alreadyPaid = beneficiary
        ? (await pool.query(
            `SELECT 1 FROM payments
              WHERE meet_id = $1 AND COALESCE(subject_user_id, payer_user_id) = $2
                AND subject_type = 'meet_bundle' AND status = 'paid' LIMIT 1`,
            [meetId, beneficiary],
          )).rows.length > 0
        : false;
      return res.json({
        fee: {
          currency: def.currency || org?.default_currency || null,
          already_paid: alreadyPaid,
          events,
          price: chosen ? { amount_cents: chosen.amount_cents, label: chosen.label } : null,
          payer_total_cents: chosen ? payerTotalCents(def, org, chosen.amount_cents) : null,
        },
        payments_enabled: payments.enabled,
      });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      logger.error({ err: err.message }, "[payments] read meet bundle failed");
      return res.status(500).json({ error: serviceText('Failed to read the meet bundle.') });
    }
  });

  // A signed-in diver buys the whole-meet bundle.
  router.post("/api/meets/:id/bundle/checkout", verifyToken, async (req, res) => {
    if (!ensurePayments(res)) return;
    const meetId = req.params.id;
    try {
      const subjectUserId = await validateGuardian(req, req.body?.subject_user_id);
      const m = await pool.query("SELECT id, name, org_id FROM meets WHERE id = $1", [meetId]);
      if (!m.rows.length) return res.status(404).json({ error: serviceText('Meet not found') });
      const orgId = m.rows[0].org_id;
      const org = await loadOrg(orgId);
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE meet_id = $1 AND scope = 'meet_bundle' AND active LIMIT 1",
        [meetId],
      );
      if (!feeRes.rows.length) return res.status(409).json({ error: serviceText('No bundle is on sale for this meet.') });
      const fee = feeRes.rows[0];
      const itemCount = (await pool.query(
        "SELECT COUNT(*)::int AS n FROM meet_bundle_items WHERE fee_definition_id = $1", [fee.id],
      )).rows[0].n;
      if (!itemCount) return res.status(409).json({ error: serviceText('This bundle has no events yet.') });
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [fee.id])).rows;

      const { url, paymentId } = await startCheckout({
        req, org, fee, prices,
        subjectType: "meet_bundle",
        meetId,
        subjectUserId,
        productName: serviceText('Meet bundle — {0}', m.rows[0].name),
        successUrl: `${APP_BASE_URL}/payments/return?status=paid&flow=meet`,
        cancelUrl: `${APP_BASE_URL}/payments/return?status=canceled&flow=meet`,
      });
      return res.json({ url, payment_id: paymentId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] meet bundle checkout failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Checkout failed') });
    }
  });

  // Full membership-fee config (all variants) for the org admin's editor.
  router.get("/api/orgs/:id/membership-fee", requireOrgRole(["org_admin"]), async (req, res) => {
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    try {
      const feeRes = await pool.query(
        `SELECT * FROM fee_definitions
          WHERE org_id = $1 AND scope = 'membership' AND active
            AND tier IS NOT DISTINCT FROM $2 LIMIT 1`,
        [orgId, req.query.tier || null],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      return res.json({ fee: await feeConfigResponse(pool, feeRes.rows[0]), payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read membership fee failed");
      return res.status(500).json({ error: serviceText('Failed to read the membership fee.') });
    }
  });

  // Diver-facing: what would membership (optionally a given tier) cost me?
  // Mirrors GET /api/events/:id/fee: resolved price, no admin gate.
  router.get("/api/orgs/:id/membership", optionalAuth, async (req, res) => {
    const orgId = req.params.id;
    try {
      const tier = req.query.tier || null;
      const feeRes = await pool.query(
        `SELECT * FROM fee_definitions
          WHERE org_id = $1 AND scope = 'membership' AND active
            AND tier IS NOT DISTINCT FROM $2 LIMIT 1`,
        [orgId, tier],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      const def = feeRes.rows[0];
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [def.id])).rows;
      const chosen = resolvePrice(prices, { isMember: false });
      const org = await loadOrg(orgId);
      // MembershipView's "Paying for" picker sends the dependent here. The
      // card used to answer for the guardian regardless, so a guardian who
      // was a member saw "Member" and no Pay button on their child's card.
      const beneficiary = await readBeneficiary(req);
      const current = beneficiary
        ? (await pool.query(
            `SELECT MAX(period_end) AS period_end,
                    MAX(period_end) <= CURRENT_DATE + make_interval(days => $4) AS renewable
               FROM memberships
              WHERE org_id = $1 AND user_id = $2 AND status = 'active' AND period_end > now()
                AND tier IS NOT DISTINCT FROM $3`,
            [orgId, beneficiary, tier, RENEWAL_WINDOW_DAYS],
          )).rows[0]
        : null;
      const alreadyMember = !!current?.period_end;
      return res.json({
        fee: {
          currency: def.currency || org?.default_currency || null,
          tier: def.tier,
          already_member: alreadyMember,
          period_end: current?.period_end || null,
          // Inside the renewal window the checkout sells a renewal, so the
          // card keeps its Pay button next to "Member until" (see
          // refuseOutsideRenewalWindow for the rule this mirrors).
          renewable: alreadyMember && current.renewable === true,
          price: chosen ? { amount_cents: chosen.amount_cents, label: chosen.label } : null,
          payer_total_cents: chosen ? payerTotalCents(def, org, chosen.amount_cents) : null,
        },
        payments_enabled: payments.enabled,
      });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      logger.error({ err: err.message }, "[payments] read membership (diver) failed");
      return res.status(500).json({ error: serviceText('Failed to read membership.') });
    }
  });

  // ---- Donations --------------------------------------------------
  // A federation accepts fundraising donations with optional preset amounts;
  // any signed-in supporter donates a chosen amount. Org-level; the amount is
  // buyer-picked, so there's no fixed fee_price (upsertFee with no prices).

  const MIN_DONATION_CENTS = 100;
  // Upper bound so an oversized amount is a clean 400, not an int4-overflow
  // 500. £1,000,000 leaves headroom under int4 max even once a pass-to-payer
  // fee is added on top.
  const MAX_DONATION_CENTS = 100000000;

  // Federation configures donations (currency + suggested preset amounts).
  router.put("/api/orgs/:id/donation", requireOrgRole(["org_admin"]), async (req, res) => {
    if (!ensurePayments(res)) return;
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    const body = req.body || {};
    // Sanitise presets to positive integer minor-unit amounts (max 8).
    const suggested = Array.isArray(body.suggested_amounts)
      ? body.suggested_amounts
          .map((n) => Math.floor(Number(n)))
          .filter((n) => Number.isInteger(n) && n >= MIN_DONATION_CENTS)
          .slice(0, 8)
      : [];
    try {
      const feeId = await upsertFee({
        orgId,
        scope: "donation",
        name: "Donation",
        body: { currency: body.currency, suggested_amounts: suggested, fee_payer: body.fee_payer },
        cleanPrices: [],
      });
      return res.json({ id: feeId, suggested_amounts: suggested });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] set donation failed");
      return res.status(500).json({ error: serviceText('Failed to save donation settings.') });
    }
  });

  // Public: is this federation accepting donations, and what presets?
  router.get("/api/orgs/:id/donation", optionalAuth, async (req, res) => {
    const orgId = req.params.id;
    try {
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE org_id = $1 AND scope = 'donation' AND active LIMIT 1",
        [orgId],
      );
      if (!feeRes.rows.length) return res.json({ donation: null, payments_enabled: payments.enabled });
      const def = feeRes.rows[0];
      const org = await loadOrg(orgId);
      return res.json({
        donation: {
          currency: def.currency || org?.default_currency || null,
          suggested_amounts: def.suggested_amounts || [],
          min_amount_cents: MIN_DONATION_CENTS,
        },
        payments_enabled: payments.enabled,
      });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read donation failed");
      return res.status(500).json({ error: serviceText('Failed to read donation settings.') });
    }
  });

  // A supporter donates a chosen amount.
  router.post("/api/orgs/:id/donate/checkout", verifyToken, async (req, res) => {
    if (!ensurePayments(res)) return;
    const orgId = req.params.id;
    const amountCents = Math.floor(Number((req.body || {}).amount_cents));
    if (!Number.isInteger(amountCents) || amountCents < MIN_DONATION_CENTS || amountCents > MAX_DONATION_CENTS) {
      return res.status(400).json({ error: serviceText('Please enter a valid donation amount.') });
    }
    try {
      const org = await loadOrg(orgId);
      if (!org) return res.status(404).json({ error: serviceText('Organisation not found') });
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE org_id = $1 AND scope = 'donation' AND active LIMIT 1",
        [orgId],
      );
      if (!feeRes.rows.length) return res.status(409).json({ error: serviceText('This federation isn\'t accepting donations.') });

      const { url, paymentId } = await startDonationCheckout({ req, org, fee: feeRes.rows[0], amountCents });
      return res.json({ url, payment_id: paymentId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] donation checkout failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Checkout failed') });
    }
  });

  // ---- Fines (disciplinary, referee-issued, appealable) -----------
  // A referee (or org_admin) issues a fine against a person; the person pays
  // or appeals it; an org_admin adjudicates the appeal (upheld => waived,
  // dismissed => back to owed). Paying is blocked while an appeal is pending.

  const FINE_MIN_CENTS = 100;
  const FINE_MAX_CENTS = 100000000;

  // Shape a fine row for the API (no raw internals).
  function fineOut(f) {
    return {
      id: f.id, amount_cents: f.amount_cents, currency: f.currency, reason: f.reason,
      status: f.status, appeal_status: f.appeal_status, appeal_reason: f.appeal_reason,
      event_id: f.event_id, issued_at: f.issued_at,
      liable_user_id: f.liable_user_id, liable_name: f.liable_name,
      issued_by_name: f.issued_by_name,
    };
  }

  // Retire any in-flight checkout for a fine before appealing/waiving it, so
  // a still-open Stripe session can't settle a fine that's no longer owed.
  // Race-safe via lib/payment-lifecycle: 'paid' means the payment settled
  // (caller 409s), 'unavailable' means Stripe couldn't be consulted (caller
  // 503s and the action can be retried). Requires fine.payment_id.
  async function retireInFlightFinePayment(fine) {
    if (!fine.payment_id) return "retired";
    const p = (await pool.query(
      "SELECT id, status, stripe_checkout_session FROM payments WHERE id = $1",
      [fine.payment_id],
    )).rows[0];
    return retirePendingPayment({ pool, payments, logger }, p);
  }

  // Insert a pending payment into a one-live slot; when an earlier attempt
  // blocks it (23505 on the partial unique index), RESUME that attempt's
  // still-open Stripe session (same URL, same price) or retire a dead one
  // and retry the insert once. Only a genuinely PAID blocker keeps the 409.
  // Before this, an abandoned checkout dead-ended the payer behind a 409
  // for up to 24 hours (Checkout's default session lifetime) with no
  // self-service recovery on ANY payment type.
  //
  //   insert()       -> resolves to the new payment id (may throw pg errors)
  //   findBlocking() -> resolves to the blocking payment row
  //                     {id, status, stripe_checkout_session} or undefined
  //
  // Returns { paymentId } for a fresh insert or { resumedUrl, paymentId }
  // when the payer should be sent back into their existing session.
  //
  // actingUserId: whoever is trying to pay right now. Two different
  // people can contest one slot whenever its unique index doesn't key on
  // the payer: fines and entry charges (fine_id / entry_charge_id), and
  // every guardian-payable purchase in startCheckout, whose indexes key
  // on the beneficiary. Once a guardian may pay for a dependent, both of
  // them can be mid-checkout on the same row.
  //
  // Handing the second caller the first caller's open Stripe session
  // would take the money off card B while the payment row still names
  // user A as payer. The federation gets paid either way, but the ledger
  // lies, the person who actually paid never sees it in their history,
  // and a later refund emails the wrong human. So when the blocking
  // attempt belongs to somebody else, retire it and insert a fresh row
  // rather than resuming into it.
  async function insertPaymentOrResume({ insert, findBlocking, alreadyDoneMessage, actingUserId = null }) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return { paymentId: await insert() };
      } catch (e) {
        if (e.code !== "23505") throw e;
        const blocking = await findBlocking();

        if (actingUserId && blocking?.payer_user_id && blocking.payer_user_id !== actingUserId) {
          const retired = await retirePendingPayment({ pool, payments, logger }, blocking);
          if (retired === "paid") {
            const err = new Error(alreadyDoneMessage);
            err.status = 409;
            throw err;
          }
          if (retired === "unavailable") {
            const err = new Error(serviceText("Couldn't check the existing payment attempt with Stripe — please try again."));
            err.status = 503;
            throw err;
          }
          continue; // retired or gone: the slot is free, retry the insert.
        }

        const outcome = await resumeOrRetireCheckout({ pool, payments, logger }, blocking);
        if (outcome.url) return { resumedUrl: outcome.url, paymentId: outcome.paymentId };
        if (outcome.paid) {
          const err = new Error(alreadyDoneMessage);
          err.status = 409;
          throw err;
        }
        if (outcome.unavailable) {
          const err = new Error(serviceText("Couldn't check your previous payment attempt with Stripe — please try again."));
          err.status = 503;
          throw err;
        }
        // retired -> the slot is free; loop to retry the insert once.
      }
    }
    const err = new Error(alreadyDoneMessage);
    err.status = 409;
    throw err;
  }

  // Referee / org_admin issues a fine against a person in their org.
  router.post("/api/fines", requireOrgRole(["referee", "org_admin"]), async (req, res) => {
    if (!ensurePayments(res)) return;
    const body = req.body || {};
    const amountCents = Math.floor(Number(body.amount_cents));
    if (!Number.isInteger(amountCents) || amountCents < FINE_MIN_CENTS || amountCents > FINE_MAX_CENTS) {
      return res.status(400).json({ error: serviceText('A valid fine amount is required.') });
    }
    if (!body.liable_user_id) return res.status(400).json({ error: serviceText('Who the fine is for is required.') });
    const reason = (body.reason || "").toString().trim();
    if (!reason) return res.status(400).json({ error: serviceText('A reason for the fine is required.') });
    try {
      const liable = (await pool.query("SELECT id, org_id FROM users WHERE id = $1", [body.liable_user_id])).rows[0];
      if (!liable) return res.status(404).json({ error: serviceText('Person not found.') });
      const orgId = liable.org_id;
      if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('You can only fine people in your own federation.') });
      const org = await loadOrg(orgId);
      const currency = org?.default_currency;
      if (!currency) return res.status(409).json({ error: serviceText('The federation\'s currency is not configured.') });
      let eventId = null;
      if (body.event_id) {
        const ev = (await pool.query("SELECT id FROM events WHERE id = $1 AND org_id = $2", [body.event_id, orgId])).rows[0];
        if (!ev) return res.status(400).json({ error: serviceText('That event isn\'t in this federation.') });
        eventId = ev.id;
      }
      const ins = await pool.query(
        `INSERT INTO fines (org_id, liable_user_id, issued_by, event_id, amount_cents, currency, reason, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'owed') RETURNING id`,
        [orgId, body.liable_user_id, req.user.id, eventId, amountCents, currency, reason],
      );
      recordAudit(pool, {
        ...auditFromReq(req), org_id: orgId,
        entity_type: "fine", entity_id: ins.rows[0].id,
        action: "fine.issued",
        metadata: { liable_user_id: body.liable_user_id, amount_cents: amountCents, currency, reason },
      }).catch(() => {});
      // The fined person hears about the debt the moment it exists.
      email?.sendFineIssuedEmail?.(ins.rows[0].id);
      return res.json({ id: ins.rows[0].id, amount_cents: amountCents });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] issue fine failed");
      return res.status(500).json({ error: serviceText('Failed to issue the fine.') });
    }
  });

  // Referee / org_admin lists their org's fines.
  router.get("/api/fines", requireOrgRole(["referee", "org_admin"]), async (req, res) => {
    try {
      const isSys = req.user.is_system_admin;
      const rows = (await pool.query(
        `SELECT f.*, lu.full_name AS liable_name, iu.full_name AS issued_by_name
           FROM fines f
           JOIN users lu ON lu.id = f.liable_user_id
           LEFT JOIN users iu ON iu.id = f.issued_by
          WHERE ($2::boolean OR f.org_id = $1)
          ORDER BY f.issued_at DESC`,
        [req.user.org_id, isSys],
      )).rows;
      return res.json({ fines: rows.map(fineOut), payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] list fines failed");
      return res.status(500).json({ error: serviceText('Failed to list fines.') });
    }
  });

  // The person's own fines, ALL of them, not just the payable ones, so
  // appeal outcomes are visible (a dismissed appeal used to silently revert
  // to 'owed' and an upheld one silently vanished from this list).
  // Same ?subject_user_id= switch as /api/me/charges above.
  router.get("/api/me/fines", verifyToken, async (req, res) => {
    try {
      // Guardian authority is per-federation, so a dependent's list is
      // clamped to the guardian's own org. Your OWN list isn't clamped:
      // transfer federations and you must still be able to see, and pay,
      // whatever the old one fined you.
      const onBehalfOf = await validateGuardian(req, req.query.subject_user_id);
      const subject = onBehalfOf || req.user.id;
      const rows = (await pool.query(
        `SELECT f.*, lu.full_name AS liable_name, iu.full_name AS issued_by_name
           FROM fines f
           JOIN users lu ON lu.id = f.liable_user_id
           LEFT JOIN users iu ON iu.id = f.issued_by
          WHERE f.liable_user_id = $1
            AND ($2::uuid IS NULL OR f.org_id = $2)
          ORDER BY f.issued_at DESC
          LIMIT 100`,
        [subject, onBehalfOf ? req.user.org_id : null],
      )).rows;
      return res.json({ fines: rows.map(fineOut), payments_enabled: payments.enabled });
    } catch (err) {
      if (err.status === 403) return res.status(403).json({ error: err.message });
      logger.error({ err: err.message }, "[payments] read my fines failed");
      return res.status(500).json({ error: serviceText('Failed to read your fines.') });
    }
  });

  // The fined person appeals an owed fine.
  router.post("/api/fines/:id/appeal", verifyToken, async (req, res) => {
    const reason = ((req.body || {}).reason || "").toString().trim();
    if (!reason) return res.status(400).json({ error: serviceText('An appeal reason is required.') });
    try {
      const f = (await pool.query("SELECT id, org_id, liable_user_id, status, payment_id FROM fines WHERE id = $1", [req.params.id])).rows[0];
      if (!f) return res.status(404).json({ error: serviceText('Fine not found') });
      if (f.liable_user_id !== req.user.id) return res.status(403).json({ error: serviceText('Forbidden') });
      if (f.status !== "owed") return res.status(409).json({ error: serviceText('Cannot appeal a fine that is {0}.', f.status) });
      // Don't let an appeal race an in-flight checkout, retire it, or block
      // the appeal if the payment already settled (or Stripe is unreachable).
      const outcome = await retireInFlightFinePayment(f);
      if (retireBlocked(res, outcome, serviceText("This fine has already been paid."))) return;
      const upd = await pool.query(
        "UPDATE fines SET status = 'appealed', appeal_status = 'pending', appeal_reason = $2 WHERE id = $1 AND status = 'owed' RETURNING id",
        [req.params.id, reason],
      );
      if (!upd.rowCount) {
        // The fine left 'owed' between our read and this write (e.g. the
        // webhook just settled it), so report reality, not a phantom appeal.
        const fresh = (await pool.query("SELECT status FROM fines WHERE id = $1", [req.params.id])).rows[0];
        return res.status(409).json({ error: serviceText('Cannot appeal a fine that is {0}.', fresh?.status || "gone") });
      }
      return res.json({ status: "appealed" });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] appeal fine failed");
      return res.status(500).json({ error: serviceText('Failed to file the appeal.') });
    }
  });

  // An org_admin adjudicates a pending appeal.
  router.post("/api/fines/:id/appeal/review", requireOrgRole(["org_admin"]), async (req, res) => {
    const decision = (req.body || {}).decision;
    if (!['upheld', 'dismissed'].includes(decision)) {
      return res.status(400).json({ error: serviceText('decision must be \'upheld\' or \'dismissed\'.') });
    }
    try {
      const f = (await pool.query("SELECT id, org_id, status, issued_by FROM fines WHERE id = $1", [req.params.id])).rows[0];
      if (!f) return res.status(404).json({ error: serviceText('Fine not found') });
      if (!ownsOrg(req, f.org_id)) return res.status(403).json({ error: serviceText('Forbidden') });
      // Separation of duties: the issuer can't adjudicate their own fine.
      if (f.issued_by === req.user.id && !req.user.is_system_admin) {
        return res.status(403).json({ error: serviceText('You cannot review an appeal on a fine you issued.') });
      }
      if (f.status !== "appealed") return res.status(409).json({ error: serviceText('No pending appeal on a fine that is {0}.', f.status) });
      // Upheld = the appeal succeeds => the fine is waived. Dismissed = it
      // stands => back to owed.
      const newStatus = decision === "upheld" ? "waived" : "owed";
      const upd = await pool.query(
        "UPDATE fines SET status = $2, appeal_status = $3, appeal_reviewed_by = $4 WHERE id = $1 AND status = 'appealed' RETURNING id",
        [req.params.id, newStatus, decision, req.user.id],
      );
      if (!upd.rowCount) {
        const fresh = (await pool.query("SELECT status FROM fines WHERE id = $1", [req.params.id])).rows[0];
        return res.status(409).json({ error: serviceText('No pending appeal on a fine that is {0}.', fresh?.status || "gone") });
      }
      recordAudit(pool, {
        ...auditFromReq(req), org_id: f.org_id,
        entity_type: "fine", entity_id: f.id,
        action: "fine.appeal_decided", metadata: { decision, new_status: newStatus },
      }).catch(() => {});
      // The fined person learns the outcome. Dismissed silently reverting
      // to 'owed' (or upheld silently vanishing) was invisible before.
      email?.sendAppealDecisionEmail?.(req.params.id, decision);
      return res.json({ status: newStatus, appeal_status: decision });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] review appeal failed");
      return res.status(500).json({ error: serviceText('Failed to review the appeal.') });
    }
  });

  // Referee / org_admin waives a fine (owed or under appeal).
  router.post("/api/fines/:id/waive", requireOrgRole(["referee", "org_admin"]), async (req, res) => {
    try {
      const f = (await pool.query("SELECT id, org_id, status, payment_id FROM fines WHERE id = $1", [req.params.id])).rows[0];
      if (!f) return res.status(404).json({ error: serviceText('Fine not found') });
      if (!ownsOrg(req, f.org_id)) return res.status(403).json({ error: serviceText('Forbidden') });
      if (!['owed', 'appealed'].includes(f.status)) {
        return res.status(409).json({ error: serviceText('Cannot waive a fine that is {0}.', f.status) });
      }
      // Kill any in-flight checkout so the person can't pay a waived fine.
      const outcome = await retireInFlightFinePayment(f);
      if (retireBlocked(res, outcome, serviceText("This fine has already been paid — refund it instead of waiving."))) return;
      const upd = await pool.query(
        "UPDATE fines SET status = 'waived' WHERE id = $1 AND status IN ('owed', 'appealed') RETURNING id",
        [req.params.id],
      );
      if (!upd.rowCount) {
        const fresh = (await pool.query("SELECT status FROM fines WHERE id = $1", [req.params.id])).rows[0];
        return res.status(409).json({ error: serviceText('Cannot waive a fine that is {0}.', fresh?.status || "gone") });
      }
      recordAudit(pool, {
        ...auditFromReq(req), org_id: f.org_id,
        entity_type: "fine", entity_id: f.id, action: "fine.waived",
      }).catch(() => {});
      return res.json({ status: "waived" });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] waive fine failed");
      return res.status(500).json({ error: serviceText('Failed to waive the fine.') });
    }
  });

  // The fined person pays an owed fine (blocked while under appeal).
  router.post("/api/fines/:id/checkout", verifyToken, async (req, res) => {
    if (!ensurePayments(res)) return;
    try {
      const fine = (await pool.query("SELECT * FROM fines WHERE id = $1", [req.params.id])).rows[0];
      if (!fine) return res.status(404).json({ error: serviceText('Fine not found') });
      const onBehalfOfFine = await assertCanActFor(req, fine.liable_user_id, fine.org_id);
      if (fine.status !== "owed") return res.status(409).json({ error: serviceText('This fine is {0}.', fine.status) });
      const org = await loadOrg(fine.org_id);
      const { url, paymentId } = await startFineCheckout({ req, org, fine, onBehalf: onBehalfOfFine });
      return res.json({ url, payment_id: paymentId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] fine checkout failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Checkout failed') });
    }
  });

  // ---- Club affiliation / accreditation fees ----------------------
  // The FEDERATION (org_admin) sets the price its clubs pay; the CLUB
  // (requireClubAdmin: org_admin of the club's org OR a club_admins row)
  // pays it. One org-wide fee per kind (club_id NULL) for this first cut;
  // the schema also allows per-club overrides.

  // Federation sets/updates a club affiliation or accreditation fee.
  router.put("/api/orgs/:id/club-fee", requireOrgRole(["org_admin"]), async (req, res) => {
    if (!ensurePayments(res)) return;
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    const body = req.body || {};
    if (!requirePrices(body, res)) return;
    const v = validatePrices(body.prices, { flat: true });
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      const scope = clubScope(body.kind);
      // A club fee is a single FLAT price, the payer is a CLUB, never a
      // "member", so audience tiers / time windows are meaningless and would
      // only let the fee silently vanish at resolve time (resolveClubFee
      // resolves isMember:false at now). Force audience 'all', no window.
      const feeId = await upsertFee({
        orgId,
        scope,
        name: body.name || (scope === "club_accreditation" ? serviceText("Club accreditation") : serviceText("Club affiliation")),
        body,
        cleanPrices: v.prices,
      });
      return res.json({ id: feeId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] set club fee failed");
      return res.status(500).json({ error: serviceText('Failed to save the club fee.') });
    }
  });

  // Full club-fee config (all variants) for the federation's editor.
  router.get("/api/orgs/:id/club-fee", requireOrgRole(["org_admin"]), async (req, res) => {
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    try {
      const scope = clubScope(req.query.kind);
      const feeRes = await pool.query(
        `SELECT * FROM fee_definitions
          WHERE org_id = $1 AND scope = $2 AND active AND club_id IS NULL LIMIT 1`,
        [orgId, scope],
      );
      if (!feeRes.rows.length) return res.json({ fee: null, payments_enabled: payments.enabled });
      return res.json({ fee: await feeConfigResponse(pool, feeRes.rows[0]), payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read club fee config failed");
      return res.status(500).json({ error: serviceText('Failed to read the club fee.') });
    }
  });

  // Club-facing: what does affiliation/accreditation cost this club, and
  // is it currently active? Readable by the club's admins and the
  // federation (requireClubAdmin allows both). req.club is stashed by the
  // guard.
  router.get("/api/clubs/:id/affiliation", requireClubAdmin(), async (req, res) => {
    const clubId = req.params.id;
    const orgId = req.club.org_id;
    try {
      const kind = req.query.kind === "accreditation" ? "accreditation" : "affiliation";
      const scope = clubScope(kind);
      const def = await resolveClubFee(pool, orgId, scope, clubId);
      const club = (await pool.query("SELECT name FROM clubs WHERE id = $1", [clubId])).rows[0];
      const current = (await pool.query(
        `SELECT status, period_end,
                period_end <= CURRENT_DATE + make_interval(days => $4) AS renewable
           FROM club_affiliations
          WHERE org_id = $1 AND club_id = $2 AND kind = $3
            AND status = 'active' AND period_end > CURRENT_DATE
          ORDER BY period_end DESC LIMIT 1`,
        [orgId, clubId, kind, RENEWAL_WINDOW_DAYS],
      )).rows[0];
      const renewable = !!current && current.renewable === true;
      if (!def) {
        return res.json({
          fee: {
            kind, club_name: club?.name || null, active: !!current, period_end: current?.period_end || null,
            renewable, price: null,
          },
          payments_enabled: payments.enabled,
        });
      }
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [def.id])).rows;
      const chosen = resolvePrice(prices, { isMember: false });
      const org = await loadOrg(orgId);
      return res.json({
        fee: {
          kind,
          club_name: club?.name || null,
          currency: def.currency || org?.default_currency || null,
          payer_total_cents: chosen ? payerTotalCents(def, org, chosen.amount_cents) : null,
          active: !!current,
          period_end: current?.period_end || null,
          renewable,
          price: chosen ? { amount_cents: chosen.amount_cents, label: chosen.label } : null,
        },
        payments_enabled: payments.enabled,
      });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read club affiliation failed");
      return res.status(500).json({ error: serviceText('Failed to read the club fee.') });
    }
  });

  // ---- Official / coach accreditation fees ------------------------
  // The FEDERATION (org_admin) sets a per-role accreditation price; an
  // OFFICIAL self-pays it. Org-wide annual for this cut (meet_id NULL); the
  // schema also allows per-meet passes. One flat price per role.

  // Federation sets/updates the accreditation fee for a role.
  router.put("/api/orgs/:id/official-fee", requireOrgRole(["org_admin"]), async (req, res) => {
    if (!ensurePayments(res)) return;
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    const body = req.body || {};
    if (!OFFICIAL_ROLES.includes(body.role_type)) {
      return res.status(400).json({ error: serviceText('A valid role_type is required.') });
    }
    if (!requirePrices(body, res)) return;
    const v = validatePrices(body.prices, { flat: true });
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      // A flat per-role price (audience 'all', no window). Accreditation
      // isn't member-tiered, and a member/windowed variant would silently
      // vanish at resolve time (resolveOfficialFee resolves isMember:false).
      const feeId = await upsertFee({
        orgId,
        scope: "official_accreditation",
        roleType: body.role_type,
        name: serviceText("{0} accreditation", body.role_type),
        body,
        cleanPrices: v.prices,
      });
      return res.json({ id: feeId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] set official fee failed");
      return res.status(500).json({ error: serviceText('Failed to save the accreditation fee.') });
    }
  });

  // Full accreditation-fee config (all variants) for the federation's editor.
  router.get("/api/orgs/:id/official-fee", requireOrgRole(["org_admin"]), async (req, res) => {
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    if (!OFFICIAL_ROLES.includes(req.query.role_type)) {
      return res.status(400).json({ error: serviceText('A valid role_type is required.') });
    }
    try {
      const def = await resolveOfficialFee(pool, orgId, req.query.role_type);
      if (!def) return res.json({ fee: null, payments_enabled: payments.enabled });
      return res.json({ fee: await feeConfigResponse(pool, def), payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read official fee config failed");
      return res.status(500).json({ error: serviceText('Failed to read the accreditation fee.') });
    }
  });

  // Official-facing: what does accreditation for this role cost me, and am I
  // currently accredited? Scoped to the caller's own org.
  router.get("/api/orgs/:id/official-accreditation", verifyToken, async (req, res) => {
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    const roleType = req.query.role_type;
    if (!OFFICIAL_ROLES.includes(roleType)) {
      return res.status(400).json({ error: serviceText('A valid role_type is required.') });
    }
    try {
      const def = await resolveOfficialFee(pool, orgId, roleType);
      const current = (await pool.query(
        `SELECT status, period_end,
                period_end <= CURRENT_DATE + make_interval(days => $4) AS renewable
           FROM official_accreditations
          WHERE org_id = $1 AND user_id = $2 AND role_type = $3 AND meet_id IS NULL
            AND status = 'active' AND (period_end IS NULL OR period_end > CURRENT_DATE)
          ORDER BY period_end DESC NULLS LAST LIMIT 1`,
        [orgId, req.user.id, roleType, RENEWAL_WINDOW_DAYS],
      )).rows[0];
      const renewable = !!current && current.renewable === true;
      if (!def) {
        return res.json({
          fee: { role_type: roleType, active: !!current, period_end: current?.period_end || null, renewable, price: null },
          payments_enabled: payments.enabled,
        });
      }
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [def.id])).rows;
      const chosen = resolvePrice(prices, { isMember: false });
      const org = await loadOrg(orgId);
      return res.json({
        fee: {
          role_type: roleType,
          currency: def.currency || org?.default_currency || null,
          active: !!current,
          period_end: current?.period_end || null,
          renewable,
          price: chosen ? { amount_cents: chosen.amount_cents, label: chosen.label } : null,
          payer_total_cents: chosen ? payerTotalCents(def, org, chosen.amount_cents) : null,
        },
        payments_enabled: payments.enabled,
      });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read official accreditation failed");
      return res.status(500).json({ error: serviceText('Failed to read the accreditation fee.') });
    }
  });

  // ---- Checkout ----------------------------------------------------

  // Diver pays the entry fee for an event.
  router.post("/api/events/:id/checkout", verifyToken, async (req, res) => {
    if (!ensurePayments(res)) return;
    const eventId = req.params.id;
    try {
      const subjectUserId = await validateGuardian(req, req.body?.subject_user_id);
      const ev = await pool.query("SELECT id, name, org_id FROM events WHERE id = $1", [eventId]);
      if (!ev.rows.length) return res.status(404).json({ error: serviceText('Event not found') });
      const orgId = ev.rows[0].org_id;
      const org = await loadOrg(orgId);
      const feeRes = await pool.query(
        "SELECT * FROM fee_definitions WHERE event_id = $1 AND scope = 'event_entry' AND active LIMIT 1",
        [eventId],
      );
      if (!feeRes.rows.length) return res.status(409).json({ error: serviceText('No entry fee is set for this event.') });
      const fee = feeRes.rows[0];
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [fee.id])).rows;

      const late = await resolveLateFee(pool, eventId);
      const surchargeCents = late && late.applies ? late.surchargeCents : 0;

      const { url, paymentId } = await startCheckout({
        req,
        org,
        fee,
        prices,
        subjectType: "event_entry",
        eventId,
        surchargeCents,
        subjectUserId,
        productName: surchargeCents
          ? serviceText("Entry (incl. late fee) — {0}", ev.rows[0].name)
          : `Entry — ${ev.rows[0].name}`,
        successUrl: `${APP_BASE_URL}/payments/return?status=paid&flow=entry`,
        cancelUrl: `${APP_BASE_URL}/payments/return?status=canceled&flow=entry`,
      });
      return res.json({ url, payment_id: paymentId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] event checkout failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Checkout failed') });
    }
  });

  // User pays the federation's membership fee.
  router.post("/api/orgs/:id/membership/checkout", verifyToken, async (req, res) => {
    if (!ensurePayments(res)) return;
    const orgId = req.params.id;
    try {
      const subjectUserId = await validateGuardian(req, req.body?.subject_user_id);
      const org = await loadOrg(orgId);
      if (!org) return res.status(404).json({ error: serviceText('Organisation not found') });
      const tier = (req.body && req.body.tier) ? String(req.body.tier).slice(0, 40) : null;
      const feeRes = await pool.query(
        `SELECT * FROM fee_definitions
          WHERE org_id = $1 AND scope = 'membership' AND active
            AND tier IS NOT DISTINCT FROM $2 LIMIT 1`,
        [orgId, tier],
      );
      if (!feeRes.rows.length) return res.status(409).json({ error: serviceText('No membership fee is set for this federation.') });
      const fee = feeRes.rows[0];
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [fee.id])).rows;

      const { url, paymentId } = await startCheckout({
        req,
        org,
        fee,
        prices,
        subjectType: "membership",
        eventId: null,
        subjectUserId,
        productName: serviceText("{0} membership", org.name),
        successUrl: `${APP_BASE_URL}/payments/return?status=paid&flow=membership`,
        cancelUrl: `${APP_BASE_URL}/payments/return?status=canceled&flow=membership`,
      });
      return res.json({ url, payment_id: paymentId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] membership checkout failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Checkout failed') });
    }
  });

  // A club admin pays the federation's affiliation/accreditation fee on
  // behalf of the club. payer_type='club'; the ledger owes it to the
  // federation.
  router.post("/api/clubs/:id/affiliation/checkout", requireClubAdmin(), async (req, res) => {
    if (!ensurePayments(res)) return;
    const clubId = req.params.id;
    const orgId = req.club.org_id; // stashed by requireClubAdmin
    try {
      const kind = (req.body && req.body.kind) === "accreditation" ? "accreditation" : "affiliation";
      const org = await loadOrg(orgId);
      if (!org) return res.status(404).json({ error: serviceText('Organisation not found') });
      const fee = await resolveClubFee(pool, orgId, clubScope(kind), clubId);
      if (!fee) return res.status(409).json({ error: serviceText('No {0} fee is set for this federation.', kind) });
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [fee.id])).rows;
      const club = (await pool.query("SELECT id, name FROM clubs WHERE id = $1", [clubId])).rows[0];

      const { url, paymentId } = await startClubCheckout({ req, org, club, fee, prices, kind });
      return res.json({ url, payment_id: paymentId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] club checkout failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Checkout failed') });
    }
  });

  // An official self-pays the federation for a role accreditation.
  router.post("/api/orgs/:id/official-accreditation/checkout", verifyToken, async (req, res) => {
    if (!ensurePayments(res)) return;
    const orgId = req.params.id;
    if (!ownsOrg(req, orgId)) return res.status(403).json({ error: serviceText('Forbidden') });
    const roleType = (req.query && req.query.role_type) || (req.body && req.body.role_type);
    if (!OFFICIAL_ROLES.includes(roleType)) {
      return res.status(400).json({ error: serviceText('A valid role_type is required.') });
    }
    try {
      const org = await loadOrg(orgId);
      if (!org) return res.status(404).json({ error: serviceText('Organisation not found') });
      const fee = await resolveOfficialFee(pool, orgId, roleType);
      if (!fee) return res.status(409).json({ error: serviceText('No {0} accreditation fee is set for this federation.', roleType) });
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [fee.id])).rows;

      const { url, paymentId } = await startOfficialCheckout({ req, org, fee, prices, roleType });
      return res.json({ url, payment_id: paymentId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] official checkout failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Checkout failed') });
    }
  });

  // ---- Entry charges (scratch / no-show debits) -------------------
  // Admin issues a charge against an entrant; it sits 'owed' until the
  // entrant pays it or an admin waives it. The amount is snapshotted from
  // the configured penalty fee at issuance, so a later fee change doesn't
  // move an already-issued debit.

  // Issue a scratch / no-show charge against an entrant.
  router.post("/api/events/:id/entry-charges", requireEventManager(), async (req, res) => {
    const eventId = req.params.id;
    const orgId = req.event.org_id; // stashed by requireEventManager
    const body = req.body || {};
    if (!PENALTY_KINDS.includes(body.kind)) {
      return res.status(400).json({ error: serviceText('A valid penalty kind is required.') });
    }
    if (!body.entrant_user_id) {
      return res.status(400).json({ error: serviceText('entrant_user_id is required.') });
    }
    try {
      const entrant = (await pool.query(
        "SELECT id FROM users WHERE id = $1 AND org_id = $2",
        [body.entrant_user_id, orgId],
      )).rows[0];
      if (!entrant) return res.status(404).json({ error: serviceText('Entrant not found in this organisation.') });

      const fee = (await pool.query(
        "SELECT * FROM fee_definitions WHERE event_id = $1 AND scope = $2 AND active LIMIT 1",
        [eventId, body.kind],
      )).rows[0];
      if (!fee) return res.status(409).json({ error: serviceText('No {0} fee is set for this event.', body.kind === "no_show" ? "no-show" : "scratch") });
      const prices = (await pool.query("SELECT * FROM fee_prices WHERE fee_definition_id = $1", [fee.id])).rows;
      const chosen = resolvePrice(prices, { isMember: false });
      if (!chosen) return res.status(409).json({ error: serviceText('The penalty fee has no usable price.') });

      let chargeId;
      try {
        const ins = await pool.query(
          `INSERT INTO entry_charges
              (org_id, event_id, entrant_user_id, kind, fee_definition_id, amount_cents, triggered_by, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'owed')
           RETURNING id`,
          [orgId, eventId, body.entrant_user_id, body.kind, fee.id, chosen.amount_cents, req.user.id],
        );
        chargeId = ins.rows[0].id;
      } catch (e) {
        if (e.code === "23505") {
          return res.status(409).json({ error: serviceText('This entrant already owes a charge of this kind for this event.') });
        }
        throw e;
      }
      return res.json({ id: chargeId, amount_cents: chosen.amount_cents });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] issue entry charge failed");
      return res.status(500).json({ error: serviceText('Failed to issue the charge.') });
    }
  });

  // List an event's entry charges (admin view).
  router.get("/api/events/:id/entry-charges", requireEventManager(), async (req, res) => {
    try {
      const rows = (await pool.query(
        `SELECT ec.id, ec.kind, ec.amount_cents, ec.status, ec.triggered_at,
                ec.entrant_user_id, u.full_name AS entrant_name,
                fd.currency
           FROM entry_charges ec
           JOIN users u ON u.id = ec.entrant_user_id
           LEFT JOIN fee_definitions fd ON fd.id = ec.fee_definition_id
          WHERE ec.event_id = $1
          ORDER BY ec.triggered_at DESC`,
        [req.params.id],
      )).rows;
      return res.json({ charges: rows, payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] list entry charges failed");
      return res.status(500).json({ error: serviceText('Failed to list charges.') });
    }
  });

  // Waive an owed charge (admin). Gated by org role + same-org check.
  router.post("/api/entry-charges/:id/waive", requireOrgRole(["org_admin", "meet_manager"]), async (req, res) => {
    try {
      const charge = (await pool.query(
        "SELECT id, org_id, status, payment_id FROM entry_charges WHERE id = $1",
        [req.params.id],
      )).rows[0];
      if (!charge) return res.status(404).json({ error: serviceText('Charge not found') });
      if (!ownsOrg(req, charge.org_id)) return res.status(403).json({ error: serviceText('Forbidden') });
      if (charge.status !== "owed") {
        return res.status(409).json({ error: serviceText('Cannot waive a charge that is {0}.', charge.status) });
      }
      // Kill any in-flight checkout for this charge BEFORE waiving, otherwise
      // the entrant could complete a still-valid Stripe session and pay a
      // debit that's been waived (money captured, charge says 'waived', no
      // refund). lib/payment-lifecycle closes both races: the webhook
      // settling during the round-trip AND a session that completed at
      // Stripe moments before we tried to expire it.
      if (charge.payment_id) {
        const p = (await pool.query(
          "SELECT id, status, stripe_checkout_session FROM payments WHERE id = $1",
          [charge.payment_id],
        )).rows[0];
        const outcome = await retirePendingPayment({ pool, payments, logger }, p);
        if (retireBlocked(res, outcome, serviceText("This charge has already been paid — refund it instead of waiving."))) return;
      }
      const upd = await pool.query(
        "UPDATE entry_charges SET status = 'waived' WHERE id = $1 AND status = 'owed' RETURNING id",
        [req.params.id],
      );
      if (!upd.rowCount) {
        const fresh = (await pool.query("SELECT status FROM entry_charges WHERE id = $1", [req.params.id])).rows[0];
        return res.status(409).json({ error: serviceText('Cannot waive a charge that is {0}.', fresh?.status || "gone") });
      }
      return res.json({ status: "waived" });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] waive charge failed");
      return res.status(500).json({ error: serviceText('Failed to waive the charge.') });
    }
  });

  // Diver-facing: the charges I currently owe (across all my events).
  // ?subject_user_id=<dependent> switches to a dependent's charges,
  // once validateGuardian has confirmed the caller really is their
  // guardian. Anything else 403s before it touches a row.
  router.get("/api/me/charges", verifyToken, async (req, res) => {
    try {
      // Same org clamp as /api/me/fines: a guardian only reaches into
      // their dependent's records inside their own federation.
      const onBehalfOf = await validateGuardian(req, req.query.subject_user_id);
      const subject = onBehalfOf || req.user.id;
      const rows = (await pool.query(
        `SELECT ec.id, ec.kind, ec.amount_cents, ec.status, ec.event_id,
                e.name AS event_name, fd.currency
           FROM entry_charges ec
           JOIN events e ON e.id = ec.event_id
           LEFT JOIN fee_definitions fd ON fd.id = ec.fee_definition_id
          WHERE ec.entrant_user_id = $1 AND ec.status = 'owed'
            AND ($2::uuid IS NULL OR ec.org_id = $2)
          ORDER BY ec.triggered_at DESC`,
        [subject, onBehalfOf ? req.user.org_id : null],
      )).rows;
      return res.json({ charges: rows, payments_enabled: payments.enabled });
    } catch (err) {
      if (err.status === 403) return res.status(403).json({ error: err.message });
      logger.error({ err: err.message }, "[payments] read my charges failed");
      return res.status(500).json({ error: serviceText('Failed to read your charges.') });
    }
  });

  // A member's own payment history: every payment they made (club-paid
  // rows are excluded; those belong to club billing). Read-only; drives the
  // Payment History page + its CSV/PDF export. Returns raw fields so the SPA
  // localises the description/status client-side (fully i18n).
  router.get("/api/me/payments", verifyToken, async (req, res) => {
    try {
      const rows = (await pool.query(
        `SELECT p.id, p.created_at, p.paid_at, p.subject_type, p.status,
                p.amount_cents, p.currency, p.payer_role_type, p.subject_user_id,
                su.full_name AS subject_name,
                e.name  AS event_name,
                m.name  AS meet_name,
                f.reason AS fine_reason,
                fd.tier AS membership_tier,
                fd.name AS fee_name
           FROM payments p
           LEFT JOIN users su           ON su.id = p.subject_user_id
           LEFT JOIN events e           ON e.id  = p.event_id
           LEFT JOIN meets  m           ON m.id  = p.meet_id
           LEFT JOIN fines  f           ON f.id  = p.fine_id
           LEFT JOIN fee_definitions fd ON fd.id = p.fee_definition_id
          WHERE p.payer_user_id = $1
            AND COALESCE(p.payer_type, 'user') <> 'club'
          ORDER BY p.created_at DESC
          LIMIT 500`,
        [req.user.id],
      )).rows;
      return res.json({ payments: rows, payments_enabled: payments.enabled });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] read my payments failed");
      return res.status(500).json({ error: serviceText('Failed to read your payment history.') });
    }
  });

  // The entrant pays one of their owed charges.
  router.post("/api/entry-charges/:id/checkout", verifyToken, async (req, res) => {
    if (!ensurePayments(res)) return;
    try {
      const charge = (await pool.query("SELECT * FROM entry_charges WHERE id = $1", [req.params.id])).rows[0];
      if (!charge) return res.status(404).json({ error: serviceText('Charge not found') });
      const onBehalfOfCharge = await assertCanActFor(req, charge.entrant_user_id, charge.org_id);
      if (charge.status !== "owed") return res.status(409).json({ error: serviceText('This charge is {0}.', charge.status) });

      const org = await loadOrg(charge.org_id);
      const fee = (await pool.query("SELECT * FROM fee_definitions WHERE id = $1", [charge.fee_definition_id])).rows[0];
      if (!fee) return res.status(409).json({ error: serviceText('The penalty fee is no longer configured.') });

      const { url, paymentId } = await startChargeCheckout({ req, org, charge, fee, onBehalf: onBehalfOfCharge });
      return res.json({ url, payment_id: paymentId });
    } catch (err) {
      logger.error({ err: err.message }, "[payments] charge checkout failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Checkout failed') });
    }
  });

  // ---- Refunds -----------------------------------------------------

  // Refund a payment on the platform account (DivingHQ is the merchant of
  // record). There's no Stripe fee reversal, the platform's cut lives in our
  // payout ledger, so a refund just reduces what the federation/club is owed
  // (the balance query prorates the retained fee on partial refunds). Omit
  // amount_cents for a full refund.
  //
  // Authorisation is per-RECIPIENT, not a blanket org gate: class-enrolment
  // money belongs to the CLUB (club-private model, PR #98/#100), so only
  // that club's admins (not the federation) may refund it; every org-
  // recipient payment needs org_admin/meet_manager in the payment's org.
  // Sysadmin passes both.
  //
  // The payment row is locked FOR UPDATE for the whole operation (including
  // the Stripe call) so two concurrent refund requests can't both read the
  // same refunded_amount and pay the money out twice: the second waits,
  // re-reads, and is capped/refused against the updated row.
  //
  // Gated on Stripe being configured, not on the payments flag. A refund
  // gives back money already taken (lib/stripe createRefund asserts only
  // `configured` for the same reason), and an operator who switches
  // payments off to stop new sales still has to be able to refund.
  router.post("/api/payments/:id/refund", verifyToken, async (req, res) => {
    if (!canReconcile(payments)) {
      return res.status(503).json({ error: serviceText('Payments are not configured on this server.') });
    }
    const paymentId = req.params.id;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const r = await client.query("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [paymentId]);
      if (!r.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: serviceText('Payment not found') });
      }
      const p = r.rows[0];

      if (!req.user.is_system_admin) {
        if (p.recipient_type === "club") {
          // A seat left behind by a transfer doesn't count (CLUB_SEAT_SQL),
          // same as on every other club route.
          const isClubAdmin = (await client.query(CLUB_SEAT_SQL, [p.club_id, req.user.id])).rows.length > 0;
          if (!isClubAdmin) {
            await client.query("ROLLBACK");
            return res.status(403).json({ error: serviceText('Only this club\'s admins can refund its class payments.') });
          }
        } else {
          const roles = req.user.org_roles || [];
          const hasRole = roles.includes("org_admin") || roles.includes("meet_manager");
          if (!hasRole || req.user.org_id !== p.org_id) {
            await client.query("ROLLBACK");
            return res.status(403).json({ error: serviceText('Forbidden') });
          }
        }
      }

      if (!["paid", "partially_refunded"].includes(p.status)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: serviceText('Cannot refund a payment that is {0}.', p.status) });
      }
      if (!p.stripe_payment_intent) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: serviceText('This payment has no charge to refund yet.') });
      }
      const remaining = p.amount_cents - (p.refunded_amount_cents || 0);
      const requested = req.body && Number(req.body.amount_cents) > 0 ? Math.floor(Number(req.body.amount_cents)) : undefined;
      if (requested !== undefined && requested > remaining) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: serviceText('Only {0} {1} of this payment is still refundable.', (remaining / 100).toFixed(2), p.currency),
        });
      }

      const refund = await payments.createRefund({
        paymentIntentId: p.stripe_payment_intent,
        amountCents: requested,
        currency: p.currency,
      });

      // refund.amount is in STRIPE minor units, convert back to the
      // app's uniform hundredths before it touches the ledger.
      const refundAmountCents = refund.amount != null
        ? fromStripeAmount(p.currency, refund.amount)
        : null;
      const refunded = Math.min(
        (p.refunded_amount_cents || 0) + (refundAmountCents || requested || p.amount_cents),
        p.amount_cents,
      );
      const status = refunded >= p.amount_cents ? "refunded" : "partially_refunded";
      await client.query(
        "UPDATE payments SET status = $1, refunded_amount_cents = $2, refunded_at = now() WHERE id = $3",
        [status, refunded, paymentId],
      );
      // Full refunds roll back what the payment granted (reopen debts,
      // revoke entitlements), one shared implementation with the webhook.
      if (status === "refunded") {
        await applyFullRefundSideEffects(client, p.stripe_payment_intent);
      }
      await client.query("COMMIT");
      recordAudit(pool, {
        ...auditFromReq(req), org_id: p.org_id,
        entity_type: "payment", entity_id: p.id,
        action: "payment.refunded",
        metadata: {
          subject_type: p.subject_type, status, recipient_type: p.recipient_type,
          refunded_amount_cents: refunded, amount_cents: p.amount_cents, currency: p.currency,
        },
      }).catch(() => {});
      email?.sendPaymentRefundedEmail?.(p.id);
      return res.json({ status, refunded_amount_cents: refunded });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      logger.error({ err: err.message }, "[payments] refund failed");
      return res.status(err.status || 500).json({ error: err.message || serviceText('Refund failed') });
    } finally {
      client.release();
    }
  });

  return router;
};
