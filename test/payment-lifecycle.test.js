// lib/payment-lifecycle.js retireBlocked: the HTTP answer payments.js and
// classes.js give when a cancel / waive / edit runs into a checkout that's
// still in flight. Pure, no DB. The 503 wording is what the SPA shows, so
// it's pinned exactly.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { retireBlocked, retirePendingPayment } = require("../lib/payment-lifecycle");

test("only a confirmed expired Stripe session releases its payment slot after a failed expire", async () => {
  const payment = { id: "payment", status: "pending", stripe_checkout_session: "cs_test" };
  for (const [status, expected] of [["open", "unavailable"], [null, "unavailable"], ["complete", "paid"], ["expired", "retired"]]) {
    const writes = [];
    const pool = { query: async (...args) => { writes.push(args); return { rowCount: 1 }; } };
    const payments = {
      configured: true,
      enabled: false,
      expireCheckoutSession: async () => { throw new Error("could not expire"); },
      retrieveCheckoutSession: async () => ({ status }),
    };
    assert.equal(await retirePendingPayment({ pool, payments }, payment), expected, String(status));
    assert.equal(writes.length, expected === "retired" ? 1 : 0, String(status));
  }
});

test("an existing Stripe checkout stays pending when Stripe is unconfigured", async () => {
  const pool = { query: () => assert.fail("the pending payment must stay in place") };
  const payment = { id: "payment", status: "pending", stripe_checkout_session: "cs_test" };
  assert.equal(await retirePendingPayment({ pool, payments: { configured: false } }, payment), "unavailable");
});

function fakeRes() {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

test("'paid' sends the caller's 409 and stops the handler", () => {
  const res = fakeRes();
  assert.equal(retireBlocked(res, "paid", "This fine has already been paid."), true);
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { error: "This fine has already been paid." });
});

test("'unavailable' is a 503 asking to try again", () => {
  const res = fakeRes();
  assert.equal(retireBlocked(res, "unavailable", "unused"), true);
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, { error: "Couldn't verify the in-flight payment with Stripe — please try again." });
});

test("'retired' and 'gone' let the change go ahead without responding", () => {
  for (const outcome of ["retired", "gone"]) {
    const res = fakeRes();
    assert.equal(retireBlocked(res, outcome, "unused"), false);
    assert.equal(res.statusCode, null);
    assert.equal(res.body, null);
  }
});
