// Contract for auth.apiFetch (src/stores/auth.js). DB-less, runs in
// test:safe. fetch and window are stubbed per test, so every case pins
// down exactly which requests the store made and where it navigated.
//
// The 401 cases are the important ones. Several signed-in endpoints
// answer 401 for "the password or code you just typed is wrong" (change
// password, 2FA confirm/disable, delete account, the referee credential
// sign-off), and treating every one of those as a dead session signed
// the Control Room operator out mid-meet.
const { test, before, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { registerSrcAlias } = require("./helpers/src-alias");

const hooked = registerSrcAlias();
let createPinia, setActivePinia, useAuthStore;

before(async () => {
  if (!hooked) return;
  ({ createPinia, setActivePinia } = await import("pinia"));
  ({ useAuthStore } = await import("../src/stores/auth.js"));
});

const SIGNED_IN = { id: "11111111-2222-3333-4444-555555555555", username: "op", org_roles: ["meet_manager"] };

let calls;
function jsonResponse(status, body) {
  return new Response(body == null ? null : JSON.stringify(body), {
    status,
    headers: body == null ? {} : { "Content-Type": "application/json" },
  });
}
// routes: { 'METHOD /path': (init) => Response }
function stubFetch(routes) {
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const key = `${(init.method || "GET").toUpperCase()} ${url}`;
    calls.push(key);
    const handler = routes[key];
    if (!handler) throw new Error(`unexpected fetch ${key}`);
    return handler(init);
  };
}

beforeEach(() => {
  globalThis.window = { location: { pathname: "/profile", href: "/profile" } };
  if (hooked) setActivePinia(createPinia());
});

function signedInStore() {
  const auth = useAuthStore();
  auth.user = { ...SIGNED_IN };
  return auth;
}

test("a cached API request stops before fetching when the session changes during the cache lookup", { skip: !hooked }, async () => {
  stubFetch({ "GET /api/example": () => jsonResponse(200, { value: "example" }) });
  const auth = signedInStore();
  const pending = auth.cachedApiFetch("/api/example");
  auth.saveSession({ ...SIGNED_IN, id: "99999999-2222-3333-4444-555555555555", locale: "en" });
  assert.deepEqual(await pending, { data: null, fromCache: false, age: 0 });
  assert.deepEqual(calls, []);
});

test("a cached API response is discarded when the session changes before it arrives", { skip: !hooked }, async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  stubFetch({ "GET /api/example": () => { started.resolve(); return response.promise; } });
  const auth = signedInStore();
  const pending = auth.cachedApiFetch("/api/example");
  await started.promise;
  auth.saveSession({ ...SIGNED_IN, id: "99999999-2222-3333-4444-555555555555", locale: "en" });
  response.resolve(jsonResponse(200, { value: "example" }));
  assert.deepEqual(await pending, { data: null, fromCache: false, age: 0 });
});

test("a denied scoreboard read completes without returning or caching the error", { skip: !hooked }, async () => {
  const denied = jsonResponse(404, { error: "Not found" });
  stubFetch({ "GET /api/scoreboard/upcoming": () => denied });
  const auth = useAuthStore();
  const result = await auth.cachedApiFetch("/api/scoreboard/upcoming");
  assert.deepEqual(result, { data: null, fromCache: false, age: 0 });
  assert.equal(denied.bodyUsed, true);
});

test("anonymous boot finishes reading the uncached session response", { skip: !hooked }, async () => {
  const session = jsonResponse(401, { error: "Not authenticated" });
  stubFetch({ "GET /api/auth/me": () => session });
  const auth = signedInStore();
  await auth.fetchMe();
  assert.equal(auth.isLoggedIn, false);
  assert.equal(session.bodyUsed, true);
});

test("a wrong-credential 401 on a live session keeps the user signed in", { skip: !hooked }, async () => {
  const session = jsonResponse(200, { user: SIGNED_IN });
  stubFetch({
    "PUT /api/users/me/password": () => jsonResponse(401, { error: "Current password is incorrect" }),
    "GET /api/auth/me": () => session,
  });
  const auth = signedInStore();
  await assert.rejects(
    auth.apiFetch("/api/users/me/password", { method: "PUT", body: "{}" }),
    (err) => err.status === 401 && err.message === "Current password is incorrect",
  );
  assert.ok(auth.isLoggedIn, "still signed in");
  assert.equal(session.bodyUsed, true);
  assert.equal(window.location.href, "/profile", "no redirect to /login");
  assert.ok(!calls.includes("POST /api/auth/logout"), "cookie not cleared");
});

test("a 401 whose session is really gone still clears it and goes to /login", { skip: !hooked }, async () => {
  stubFetch({
    "GET /api/coach/dashboard": () => jsonResponse(401, { error: "Session expired" }),
    "GET /api/auth/me": () => jsonResponse(401, { error: "Not authenticated" }),
    "POST /api/auth/logout": () => jsonResponse(200, { ok: true }),
  });
  const auth = signedInStore();
  await assert.rejects(auth.apiFetch("/api/coach/dashboard"), (err) => err.status === 401);
  assert.equal(auth.isLoggedIn, false);
  assert.equal(window.location.href, "/login");
  assert.ok(calls.includes("POST /api/auth/logout"));
});

test("an unreachable re-probe doesn't sign anyone out", { skip: !hooked }, async () => {
  stubFetch({
    "POST /api/auth/2fa/confirm": () => jsonResponse(401, { error: "Invalid code" }),
    "GET /api/auth/me": () => { throw new TypeError("Failed to fetch"); },
  });
  const auth = signedInStore();
  await assert.rejects(auth.apiFetch("/api/auth/2fa/confirm", { method: "POST" }));
  assert.ok(auth.isLoggedIn);
  assert.equal(window.location.href, "/profile");
});

test("anonymous 401s never probe or redirect", { skip: !hooked }, async () => {
  stubFetch({
    "GET /api/judges": () => jsonResponse(401, { error: "Not authenticated" }),
  });
  const auth = useAuthStore();
  await assert.rejects(auth.apiFetch("/api/judges"), (err) => err.status === 401);
  assert.deepEqual(calls, ["GET /api/judges"]);
  assert.equal(window.location.href, "/profile");
});

// The server hangs structured detail off error bodies: dive-list
// violations (lib/dive-list-submit.js), needs_totp on the credential
// sign-off. Callers branch on those, so they have to survive the throw.
test("error body fields ride along on the thrown error", { skip: !hooked }, async () => {
  stubFetch({
    "POST /api/coach/dive-lists/e1/d1": () => jsonResponse(400, {
      error: "Dive list violates the event's prescribed dives",
      violations: ["Round 2 must be 105B", "Round 4 must be 3m"],
    }),
  });
  const auth = signedInStore();
  await assert.rejects(
    auth.apiFetch("/api/coach/dive-lists/e1/d1", { method: "POST" }),
    (err) => {
      assert.equal(err.status, 400);
      assert.deepEqual(err.violations, ["Round 2 must be 105B", "Round 4 must be 3m"]);
      assert.deepEqual(err.body.violations, err.violations);
      return true;
    },
  );
});

test("a 401 needs_totp from the sign-off keeps the flag and the session", { skip: !hooked }, async () => {
  stubFetch({
    "POST /api/events/e1/dive-order/sign-off/credential": () => jsonResponse(401, { error: "TOTP code required", needs_totp: true }),
    "GET /api/auth/me": () => jsonResponse(200, { user: SIGNED_IN }),
  });
  const auth = signedInStore();
  await assert.rejects(
    auth.apiFetch("/api/events/e1/dive-order/sign-off/credential", { method: "POST" }),
    (err) => err.needs_totp === true,
  );
  assert.ok(auth.isLoggedIn);
});

// DELETE /api/dive-directory/:id answers 204 with no body. Parsing that
// as JSON threw "Unexpected end of JSON input" after the delete had
// already happened, so the page reported a failure and kept the row.
test("a 204 resolves to null instead of throwing", { skip: !hooked }, async () => {
  stubFetch({
    "DELETE /api/dive-directory/abc": () => new Response(null, { status: 204 }),
  });
  const auth = signedInStore();
  assert.equal(await auth.apiFetch("/api/dive-directory/abc", { method: "DELETE" }), null);
});

test("an empty 200 body resolves to null too", { skip: !hooked }, async () => {
  stubFetch({
    "POST /api/thing": () => new Response("", { status: 200 }),
  });
  const auth = signedInStore();
  assert.equal(await auth.apiFetch("/api/thing", { method: "POST" }), null);
});


test("a late session refresh cannot replace a newly signed-in account", { skip: !hooked }, async () => {
  let finish;
  const delayed = new Promise(resolve => { finish = resolve; });
  stubFetch({ "GET /api/auth/me": () => delayed });
  const auth = signedInStore();
  const refresh = auth.fetchMe();
  const replacement = { ...SIGNED_IN, id: "aaaaaaaa-2222-3333-4444-555555555555", locale: "en" };
  auth.saveSession({ user: replacement });
  finish(jsonResponse(200, { user: SIGNED_IN }));
  await refresh;
  assert.equal(auth.user.id, replacement.id);
});

test("an old account's delayed 401 probe cannot clear a new login", { skip: !hooked }, async () => {
  let finishProbe, signalProbe;
  const started = new Promise(resolve => { signalProbe = resolve; });
  stubFetch({
    "GET /api/coach/dashboard": () => jsonResponse(401, { error: "Session expired" }),
    "GET /api/auth/me": () => { signalProbe(); return new Promise(resolve => { finishProbe = resolve; }); },
  });
  const auth = signedInStore();
  const request = auth.apiFetch("/api/coach/dashboard");
  await started;
  const replacement = { ...SIGNED_IN, id: "aaaaaaaa-2222-3333-4444-555555555555", locale: "en" };
  auth.saveSession({ user: replacement });
  finishProbe(jsonResponse(401, { error: "Old cookie expired" }));
  await assert.rejects(request, err => err.code === "session_changed");
  assert.equal(auth.user.id, replacement.id);
  assert.equal(window.location.href, "/profile");
  assert.ok(!calls.includes("POST /api/auth/logout"));
});

test("new account 401s do not reuse the previous account's pending probe", { skip: !hooked }, async () => {
  let finishOld, signalOld;
  const started = new Promise(resolve => { signalOld = resolve; });
  let probeCount = 0;
  stubFetch({
    "GET /api/coach/dashboard": () => jsonResponse(401, { error: "Refused" }),
    "GET /api/auth/me": () => {
      probeCount++;
      if (probeCount === 1) { signalOld(); return new Promise(resolve => { finishOld = resolve; }); }
      return jsonResponse(200, { user: SIGNED_IN });
    },
  });
  const auth = signedInStore();
  const oldRequest = auth.apiFetch("/api/coach/dashboard");
  await started;
  auth.saveSession({ user: { ...SIGNED_IN, id: "aaaaaaaa-2222-3333-4444-555555555555", locale: "en" } });
  await assert.rejects(auth.apiFetch("/api/coach/dashboard"), err => err.status === 401);
  assert.equal(probeCount, 2);
  finishOld(jsonResponse(401, { error: "Old cookie expired" }));
  await assert.rejects(oldRequest, err => err.code === "session_changed");
  assert.ok(auth.isLoggedIn);
});

test("a private response body arriving after account change is discarded", { skip: !hooked }, async () => {
  let finishBody, signalBody;
  const started = new Promise(resolve => { signalBody = resolve; });
  stubFetch({ "GET /api/private": () => ({ ok: true, status: 200, text: () => {
    signalBody(); return new Promise(resolve => { finishBody = resolve; });
  } }) });
  const auth = signedInStore();
  const request = auth.apiFetch("/api/private");
  await started;
  auth.saveSession({ user: { ...SIGNED_IN, id: "aaaaaaaa-2222-3333-4444-555555555555", locale: "en" } });
  finishBody('{"private":"old account"}');
  await assert.rejects(request, err => err.code === "session_changed");
});

test("session expiry discovered by refresh discards already pending private responses", { skip: !hooked }, async () => {
  let finish;
  stubFetch({
    "GET /api/private": () => new Promise(resolve => { finish = resolve; }),
    "GET /api/auth/me": () => jsonResponse(401, { error: "Session expired" }),
  });
  const auth = signedInStore();
  const request = auth.apiFetch("/api/private");
  await auth.fetchMe();
  finish(jsonResponse(200, { private: "old account" }));
  await assert.rejects(request, err => err.code === "session_changed");
  assert.equal(auth.isLoggedIn, false);
});
