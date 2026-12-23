const { serviceText } = require('./service-copy.js');
// lib/payment-lifecycle.js: safely retiring or resuming an in-flight checkout.
//
// Several flows need to kill a payer's still-open Stripe Checkout session
// before changing the thing it pays for (waiving a fine or charge, appealing
// a fine, cancelling/repricing a class enrolment, or replacing an abandoned
// checkout with a fresh one). Doing that naively loses money in two races
// this module exists to close:
//
//   RACE A: the webhook settles the payment to 'paid' DURING our Stripe
//   round-trip. The "mark failed WHERE status='pending'" update then matches
//   zero rows, and without a re-check the caller believes the checkout was
//   safely retired and proceeds over the top of a successful payment.
//   (Found in #101 for class enrolments; the same re-check now guards every
//   caller via this helper.)
//
//   RACE B: the payer completed the session moments ago but the webhook
//   hasn't landed yet. expire() fails ("session already completed"), the
//   payment row is still 'pending', so marking it failed SUCCEEDS. Then when
//   the completed event finally arrives it finds a non-pending row and drops
//   the fulfilment: money captured, nothing granted, nothing recorded. The
//   fix is that when expire() fails we RETRIEVE the session instead;
//   'complete' means the money is (or is about to be) captured, so we report
//   "paid" and leave the row alone for the webhook.
//
// retirePendingPayment(deps, paymentRow) → 'retired' | 'paid' | 'gone' | 'unavailable'
//   'retired'     - session expired (or none existed) and the row is 'failed';
//                   the one-live slot is free.
//   'paid'        - the payment settled (or is settling); the caller must
//                   refuse its state change (409) instead of proceeding.
//   'gone'        - the row already left 'pending' for a non-paid state
//                   (failed/refunded), nothing in flight, treat as retired.
//   'unavailable' - Stripe couldn't be reached to establish the session's
//                   fate; NOTHING was changed. Callers should 503 with a
//                   "try again" message, guessing here is how money gets lost.

// Can we still talk to Stripe about money that already moved?
//
// `configured`, not `enabled`. Expiring or resuming a session that a payer
// already opened, or verifying and fulfilling a webhook for a charge taken
// before someone switched payments off, is cleanup on money that is halfway
// out the door. It has to keep working after the payments flag goes off, or
// flipping the flag strands every in-flight checkout (see lib/stripe). The
// fallback covers the test suite's fake payments objects, which have no
// `configured`. routes/stripe-webhook.js uses this one too.
function canReconcile(payments) {
  return (payments?.configured ?? payments?.enabled) === true;
}

async function retirePendingPayment(deps, p) {
  const { pool, payments, logger } = deps;
  if (!p) return "gone";
  if (["paid", "partially_refunded"].includes(p.status)) return "paid";
  if (p.status !== "pending") return "gone";
  const sessionId = p.stripe_checkout_session ?? null;

  if (sessionId) {
    if (!canReconcile(payments)) return "unavailable";
    try {
      await payments.expireCheckoutSession({ sessionId });
    } catch (expireError) {
      // RACE B: expire is refused for sessions that are no longer open.
      // Ask Stripe which terminal state it landed on before touching our row, just in case.
      try {
        const session = await payments.retrieveCheckoutSession({ sessionId });
        if (session?.status === "complete") return "paid";
        if (session?.status !== "expired") {
          logger?.warn?.({ err: expireError.message, payment: p.id, status: session?.status }, "[payment-lifecycle] checkout could not be expired; leaving pending");
          return "unavailable";
        }
      } catch (retrieveError) {
        logger?.warn?.({ err: retrieveError.message, payment: p.id }, "[payment-lifecycle] expire+retrieve both failed; leaving pending");
        return "unavailable";
      }
    }
  }

  // RACE A: only claim 'retired' if WE moved the row out of 'pending'.
  const upd = await pool.query(
    `UPDATE payments SET status = 'failed'
      WHERE id = $1 AND status = 'pending' AND stripe_checkout_session IS NOT DISTINCT FROM $2
      RETURNING id`,
    [p.id, sessionId],
  );
  if (upd.rowCount === 0) {
    const fresh = (await pool.query("SELECT id, status, stripe_checkout_session FROM payments WHERE id = $1", [p.id])).rows[0];
    if (fresh?.status === "pending") {
      // A checkout opening at the same time can attach its session once.
      // That session must be expired before we can retire the row.
      if (!sessionId && fresh.stripe_checkout_session) return retirePendingPayment(deps, fresh);
      return "unavailable";
    }
    if (["paid", "partially_refunded"].includes(fresh?.status)) return "paid";
    return "gone";
  }
  return "retired";
}

// A second checkout can retire the row while Stripe opens the first one.
// Only a still-pending row may publish a URL that accepts payment.
async function attachCheckoutSession({ pool, payments, logger }, paymentId, sessionId) {
  const attached = await pool.query(
    `UPDATE payments SET stripe_checkout_session = $1
      WHERE id = $2 AND status = 'pending'
        AND (stripe_checkout_session IS NULL OR stripe_checkout_session = $1)
      RETURNING id`,
    [sessionId, paymentId],
  );
  if (attached.rowCount) return;
  try {
    await payments.expireCheckoutSession({ sessionId });
  } catch (error) {
    logger?.warn?.({ err: error.message, payment: paymentId }, "[payment-lifecycle] could not expire an unpublished checkout");
  }
  throw Object.assign(new Error(serviceText('This payment attempt is no longer active. Please try again.')), { status: 409 });
}

// The HTTP side of a retire outcome, for routes that change something a
// checkout pays for (cancel, edit, delete). 'paid' is the caller's own 409
// message, 'unavailable' the 503 described above. Returns true when a
// response has gone out and the handler has to stop; 'retired' and 'gone'
// return false and the change goes ahead.
function retireBlocked(res, outcome, paidMessage) {
  if (outcome === "paid") {
    res.status(409).json({ error: paidMessage });
    return true;
  }
  if (outcome === "unavailable") {
    res.status(503).json({ error: serviceText('Couldn\'t verify the in-flight payment with Stripe — please try again.') });
    return true;
  }
  return false;
}

// Resume-or-retire for checkout starts: the payer hit the one-live unique
// index because a previous checkout for the same thing is still live. An
// abandoned session used to dead-end them behind a 409 for up to 24 hours
// with no self-service recovery. Now:
//   * a still-open session is RESUMED (same URL, same price) → {url},
//   * a dead/stale one is retired → {retired: true} (caller retries once),
//   * a settled one keeps the 409 → {paid: true}.
async function resumeOrRetireCheckout({ pool, payments, logger }, blocking) {
  if (!blocking) return { retired: true };
  if (["paid", "partially_refunded"].includes(blocking.status)) return { paid: true };
  if (blocking.status !== "pending") return { retired: true };

  if (canReconcile(payments) && blocking.stripe_checkout_session) {
    try {
      const session = await payments.retrieveCheckoutSession({ sessionId: blocking.stripe_checkout_session });
      if (session && session.status === "open" && session.url) {
        return { url: session.url, paymentId: blocking.id };
      }
      if (session && session.status === "complete") return { paid: true };
      // expired → fall through to retire the row.
    } catch (e) {
      logger?.warn?.({ err: e.message, payment: blocking.id }, "[payment-lifecycle] could not retrieve blocking session");
      // Try to expire it before freeing the payment slot.
    }
  }
  const outcome = await retirePendingPayment({ pool, payments, logger }, blocking);
  if (outcome === "paid") return { paid: true };
  if (outcome === "unavailable") return { unavailable: true };
  return { retired: true };
}

// Roll back what a fully-refunded payment granted. Keyed off payments that
// are now status='refunded' for this PaymentIntent, so it's idempotent and
// shared by the webhook (charge.refunded, lost disputes) and the API refund
// endpoint. "Reopen, don't cancel" for debts (fines, entry charges, class
// enrolments); REVOKE for entitlements (memberships, club affiliations,
// official accreditations) since the payer got their money back, so the
// 12-month grant goes with it.
async function applyFullRefundSideEffects(db, pi) {
  // A fully-refunded meet_bundle un-grants the per-event entries it expanded
  // into (the amount-0 event_entry rows carrying the bundle's
  // fee_definition_id), so the diver stops counting as entered.
  //
  // Matched on the diver the bundle was for, COALESCE(subject_user_id,
  // payer_user_id), as well as the payer. On the payer alone, a guardian
  // who bought the bundle for two children (or for a child and
  // themselves) lost every one of those entries when one bundle was
  // refunded. One live bundle per diver per meet (migration 083) makes
  // the pair unique.
  await db.query(
    `UPDATE payments SET status = 'refunded', refunded_at = now()
      WHERE subject_type = 'event_entry' AND amount_cents = 0 AND status = 'paid'
        AND (COALESCE(subject_user_id, payer_user_id), payer_user_id, fee_definition_id) IN (
          SELECT COALESCE(subject_user_id, payer_user_id), payer_user_id, fee_definition_id FROM payments
           WHERE stripe_payment_intent = $1 AND subject_type = 'meet_bundle' AND status = 'refunded'
        )`,
    [pi],
  );
  // A fully-refunded fine goes back to 'owed' (and frees its payment link so
  // it can be re-paid).
  await db.query(
    `UPDATE fines SET status = 'owed', payment_id = NULL
      WHERE status = 'paid' AND payment_id IN (
        SELECT id FROM payments WHERE stripe_payment_intent = $1 AND subject_type = 'fine' AND status = 'refunded'
      )`,
    [pi],
  );
  // A fully-refunded penalty re-opens its entry-charge: the money was
  // returned, so the debit is owed again (an admin can then waive it if the
  // refund was meant as forgiveness).
  await db.query(
    `UPDATE entry_charges SET status = 'owed'
      WHERE status = 'paid'
        AND payment_id IN (
          SELECT id FROM payments WHERE stripe_payment_intent = $1 AND status = 'refunded'
        )`,
    [pi],
  );
  // A fully-refunded class enrolment goes back to 'pending' (and frees its
  // payment link so the diver can retry).
  await db.query(
    `UPDATE class_enrolments SET status = 'pending', payment_id = NULL, updated_at = now()
      WHERE status = 'active' AND payment_id IN (
        SELECT id FROM payments WHERE stripe_payment_intent = $1 AND subject_type = 'class_enrolment' AND status = 'refunded'
      )`,
    [pi],
  );
  // Entitlements are REVOKED (before this, the payer kept the full period
  // after getting their money back).
  await db.query(
    `UPDATE memberships SET status = 'cancelled'
      WHERE status = 'active' AND payment_id IN (
        SELECT id FROM payments WHERE stripe_payment_intent = $1 AND subject_type = 'membership' AND status = 'refunded'
      )`,
    [pi],
  );
  await db.query(
    `UPDATE club_affiliations SET status = 'cancelled'
      WHERE status = 'active' AND payment_id IN (
        SELECT id FROM payments WHERE stripe_payment_intent = $1
          AND subject_type IN ('club_affiliation','club_accreditation') AND status = 'refunded'
      )`,
    [pi],
  );
  await db.query(
    `UPDATE official_accreditations SET status = 'cancelled'
      WHERE status = 'active' AND payment_id IN (
        SELECT id FROM payments WHERE stripe_payment_intent = $1
          AND subject_type = 'official_accreditation' AND status = 'refunded'
      )`,
    [pi],
  );
}

module.exports = {
  canReconcile, attachCheckoutSession, retirePendingPayment, retireBlocked, resumeOrRetireCheckout, applyFullRefundSideEffects,
};
