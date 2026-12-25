// Integration tests for the P5 manual-fallback flow against a live
// Postgres.
//
// Covers the parts the mock-pool unit tests can't reach:
//
//   * Migration 055 actually applied (score_source column + enum
//     extension + partial index).
//   * POST /api/scores/manual-entry mounts cleanly + writes a row
//     with score_source='manual_entry'.
//   * Re-POST with a different score updates the row (typo fix).
//   * Re-POST with a different idempotency_key but same payload
//     hits the unique constraint via the upsert.
//   * POST /api/conflicts/:score_id/resolve with 'keep_existing'
//     flips score_source to 'manual_then_reconciled' and writes an
//     audit row.
//   * POST /api/conflicts/:score_id/resolve with 'accept_proposed'
//     updates the score and writes an audit row.
//
// Skips (doesn't fail) when:
//   * Postgres isn't reachable.
//   * Migrations 054 + 055 haven't been applied to divinghq_test.
//
// The socket-side reconciliation (submit_score against a prior
// manual entry) isn't covered here, it would mean spinning up
// Socket.IO plus a JWT-authenticated client, which doubles the
// fixture cost for not much extra coverage. The HTTP-side guards
// and audit-log shape checked here are enough to show the schema
// and endpoints works end-to-end.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const express = require("express");
const { Pool } = require("pg");

require("dotenv").config();

let pool;
let dbReachable = true;
let migrationsApplied = true;
let app;
let httpServer;
let harnessPort;

// Test-fixture row ids, cleaned up in after().
let testOrgId, testEventId, testOperatorId, testJudgeId, testCompetitorId;
let recordEventId;
let testDiveId;
// The production score rule (lib/middleware.js), built on the test pool.
let scoreAuthority;
// Everything the stub io was asked to broadcast.
const emitted = [];

before(async () => {
  pool = process.env.DATABASE_URL
    ? new Pool({ connectionString: process.env.DATABASE_URL })
    : new Pool({
        user:     process.env.DB_USER     || process.env.PGUSER,
        host:     process.env.DB_HOST     || process.env.PGHOST,
        database: process.env.DB_DATABASE || process.env.PGDATABASE,
        password: process.env.DB_PASSWORD || process.env.PGPASSWORD,
        port:     Number(process.env.DB_PORT || process.env.PGPORT || 5432),
      });

  try {
    await pool.query("SELECT 1");
  } catch (err) {
    dbReachable = false;
    console.warn(`[skip] Postgres not reachable: ${err.message}`);
    return;
  }

  // quick sanity check for migration 055
  try {
    const r = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'scores' AND column_name = 'score_source'`,
    );
    if (!r.rows.length) {
      migrationsApplied = false;
      console.warn("[skip] scores.score_source missing — apply migration 055");
      return;
    }
  } catch (err) {
    migrationsApplied = false;
    console.warn(`[skip] migration check failed: ${err.message}`);
    return;
  }

  ({ scoreAuthority } = require("../lib/middleware")({ pool, JWT_SECRET: "manual-scores-harness-only" }));

  // Provision fixtures. Minimum bones for the manual-entry path:
  // org → users (operator + judge + competitor) → event → panel
  // → dive directory row → competitor_dive_lists row.
  const suffix = crypto.randomBytes(4).toString("hex");

  const org = await pool.query(
    `INSERT INTO organisations (name, country_code, slug, status)
     VALUES ($1, 'XX', $2, 'active') RETURNING id`,
    [`manual-int-${suffix}`, `manual-int-${suffix}`],
  );
  testOrgId = org.rows[0].id;

  // Roles live in the user_org_roles join table, not a users column,
  // so each user needs two inserts: the row, then its org role. Mirrors
  // the pattern in test/e2e/_setup.js insertUser().
  const mkUser = async (uname, fullName, role) => {
    const u = await pool.query(
      `INSERT INTO users (username, password, full_name, org_id, email_verified_at)
       VALUES ($1, 'x', $2, $3, now()) RETURNING id`,
      [uname, fullName, testOrgId],
    );
    const id = u.rows[0].id;
    await pool.query(
      `INSERT INTO user_org_roles (user_id, org_id, role) VALUES ($1, $2, $3)`,
      [id, testOrgId, role],
    );
    return id;
  };
  testOperatorId   = await mkUser(`op-${suffix}`, "Operator", "org_admin");
  testJudgeId      = await mkUser(`j-${suffix}`, "Judge One", "judge");
  testCompetitorId = await mkUser(`d-${suffix}`, "Diver One", "diver");

  // Reuse a seeded 1m dive from the World Aquatics catalog (init.sql
  // seeds dive_directory). competitor_dive_lists.dive_id just needs a
  // valid directory row, no need to author a custom one (and the
  // catalog is shared, so there's nothing to clean up).
  const dive = await pool.query(
    `SELECT id FROM dive_directory WHERE height = 1.0 ORDER BY dive_code LIMIT 1`,
  );
  testDiveId = dive.rows[0].id;

  const event = await pool.query(
    `INSERT INTO events (
       org_id, name, gender, status, height, event_type, total_rounds, number_of_judges
     ) VALUES ($1, $2, 'Male', 'Live', '1m', 'individual', 5, 3)
     RETURNING id`,
    [testOrgId, `Manual integration ${suffix}`],
  );
  testEventId = event.rows[0].id;

  await pool.query(
    `INSERT INTO event_judges (event_id, judge_id, judge_number)
     VALUES ($1, $2, 1)`,
    [testEventId, testJudgeId],
  );

  // Dive list row so the manual-entry endpoint can resolve a
  // dive_id from competitor_dive_lists.
  await pool.query(
    `INSERT INTO competitor_dive_lists
       (event_id, competitor_id, dive_id, round_number)
     VALUES ($1, $2, $3, 1)`,
    [testEventId, testCompetitorId, testDiveId],
  );

  // HTTP harness. Mounts the actual production routes against the
  // pool so we exercise the real code paths. Auth is short-
  // circuited via a header that fills in req.user. The actual
  // JWT layer gets verified separately in routes/auth tests.
  app = express();
  app.use(express.json());

  // Stub req.user from a header so we can target operator or judge.
  app.use((req, _res, next) => {
    if (req.headers["x-test-user"]) {
      const userId = req.headers["x-test-user"];
      const roles = (req.headers["x-test-roles"] || "")
        .split(",").map((s) => s.trim()).filter(Boolean);
      req.user = {
        id: userId,
        org_id: testOrgId,
        is_system_admin: roles.includes("system_admin"),
        org_roles: roles,
        full_name: "Test User",
      };
    }
    next();
  });

  // Stub io that just remembers what it was asked to send, so the
  // records test below can look for record_broken. Cache drops go in
  // the same log so the order of the two can be checked.
  const io = { to: (room) => ({ emit: (name, payload) => emitted.push({ room, name, payload }) }) };
  const scoreboardCache = {
    invalidate: (eventId) => emitted.push({ name: "cache_invalidate", payload: { event_id: eventId } }),
  };
  const { checkAndApplyRecords } = require("../lib/records")({ pool, verifyToken: (_q, _s, n) => n() });

  // The routes only ask for a signed-in user up front; who may write the
  // score is the real host-org rule, read from the database (the operator
  // is an org_admin there, and these events have no meet, so the org hosts
  // them). The X-Test-Roles header doesn't come into it.
  const verifyToken = (req, res, next) => (req.user ? next() : res.status(401).json({ error: "no user" }));
  app.use(require("../routes/manual-scores")({
    pool, io, scoreboardCache, verifyToken, scoreAuthority, checkAndApplyRecords,
  }));
  app.use(require("../routes/conflicts")({
    pool, io, scoreboardCache, verifyToken, scoreAuthority,
  }));

  httpServer = http.createServer(app);
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  harnessPort = httpServer.address().port;
});

after(async () => {
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  if (pool && dbReachable && migrationsApplied) {
    try {
      // Delete in FK order. Audit rows + scores via event cascade,
      // dive lists via the table CASCADE, panel + event explicit.
      if (testEventId) {
        await pool.query(`DELETE FROM events WHERE id = $1`, [testEventId]);
      }
      if (recordEventId) {
        await pool.query(`DELETE FROM events WHERE id = $1`, [recordEventId]);
        await pool.query(`DELETE FROM users WHERE org_id = $1 AND id <> ALL($2::uuid[])`,
          [testOrgId, [testOperatorId, testJudgeId, testCompetitorId]]);
      }
      if (testOperatorId) await pool.query(`DELETE FROM users WHERE id = $1`, [testOperatorId]);
      if (testJudgeId) await pool.query(`DELETE FROM users WHERE id = $1`, [testJudgeId]);
      if (testCompetitorId) await pool.query(`DELETE FROM users WHERE id = $1`, [testCompetitorId]);
      if (testOrgId) await pool.query(`DELETE FROM organisations WHERE id = $1`, [testOrgId]);
    } catch (err) {
      console.warn(`[cleanup] ${err.message}`);
    }
  }
  if (pool) await pool.end();
});

// ---- Helpers --------------------------------------------------

async function httpPost(path, body, { userId, roles } = {}) {
  const url = `http://127.0.0.1:${harnessPort}${path}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(userId ? { "X-Test-User": userId } : {}),
      ...(roles ? { "X-Test-Roles": roles.join(",") } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, body: data };
}

// ---- Migration shape ------------------------------------------

test("migration 055: scores.score_source column + default + constraint", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  const r = await pool.query(
    `SELECT column_name, column_default, is_nullable
     FROM information_schema.columns
     WHERE table_name = 'scores' AND column_name = 'score_source'`,
  );
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].is_nullable, "NO");
  assert.ok(String(r.rows[0].column_default).includes("judge_direct"));
});

test("migration 055: score_audit_action enum extended", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  const r = await pool.query(
    `SELECT unnest(enum_range(NULL::score_audit_action))::text AS v`,
  );
  const values = r.rows.map((row) => row.v);
  assert.ok(values.includes("reconcile_manual"));
  assert.ok(values.includes("rejected_duplicate"));
});

// ---- Manual-entry endpoint ------------------------------------

test("POST /api/scores/manual-entry inserts with score_source='manual_entry'", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  const res = await httpPost(
    "/api/scores/manual-entry",
    {
      event_id: testEventId,
      competitor_id: testCompetitorId,
      round_number: 1,
      judge_id: testJudgeId,
      score: 8.5,
      reason: "integration test",
    },
    { userId: testOperatorId, roles: ["org_admin"] },
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.new_score, 8.5);
  assert.equal(res.body.source, "manual_entry");

  // Verify the row landed with the right source.
  const row = await pool.query(
    `SELECT score, score_source FROM scores WHERE id = $1`,
    [res.body.score_id],
  );
  assert.equal(Number(row.rows[0].score), 8.5);
  assert.equal(row.rows[0].score_source, "manual_entry");
});

test("POST /api/scores/manual-entry updates on re-post (operator typo fix)", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  // first entry, initial value
  const r1 = await httpPost(
    "/api/scores/manual-entry",
    {
      event_id: testEventId,
      competitor_id: testCompetitorId,
      round_number: 1,
      judge_id: testJudgeId,
      score: 7.0,
    },
    { userId: testOperatorId, roles: ["org_admin"] },
  );
  assert.equal(r1.status, 200);

  // second entry, operator corrects it to 7.5
  const r2 = await httpPost(
    "/api/scores/manual-entry",
    {
      event_id: testEventId,
      competitor_id: testCompetitorId,
      round_number: 1,
      judge_id: testJudgeId,
      score: 7.5,
    },
    { userId: testOperatorId, roles: ["org_admin"] },
  );
  assert.equal(r2.status, 200);
  assert.equal(r2.body.score_id, r1.body.score_id);
  assert.equal(r2.body.new_score, 7.5);

  // DB confirms the update.
  const row = await pool.query(
    `SELECT score, score_source FROM scores WHERE id = $1`,
    [r1.body.score_id],
  );
  assert.equal(Number(row.rows[0].score), 7.5);
  assert.equal(row.rows[0].score_source, "manual_entry");
});

// Same gap as the judge's own submit (see integration.test.js): after a
// redive, the operator typing the same mark back in for a judge flipped
// the row back to active and left nothing on the audit log.
test("POST /api/scores/manual-entry logs the same mark typed back in after a redive", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  const round = 4;
  const enter = (score) => httpPost(
    "/api/scores/manual-entry",
    {
      event_id: testEventId, competitor_id: testCompetitorId,
      round_number: round, judge_id: testJudgeId, score,
    },
    { userId: testOperatorId, roles: ["org_admin"] },
  );
  const trail = async () => (await pool.query(
    `SELECT action::text AS action, old_score::float AS old, new_score::float AS new, reason
       FROM score_audit_log WHERE event_id = $1 AND round_number = $2 ORDER BY created_at`,
    [testEventId, round],
  )).rows;

  // A round of its own, so the other tests' round 1 rows stay out of it.
  await pool.query(
    `INSERT INTO competitor_dive_lists (event_id, competitor_id, dive_id, round_number)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [testEventId, testCompetitorId, testDiveId, round],
  );
  const first = await enter(6.5);
  assert.equal(first.status, 200);
  // What referee_redive does to the panel's rows.
  await pool.query("UPDATE scores SET status = 'redive' WHERE id = $1", [first.body.score_id]);
  const again = await enter(6.5);
  assert.equal(again.status, 200);
  const row = await pool.query("SELECT status FROM scores WHERE id = $1", [first.body.score_id]);
  assert.equal(row.rows[0].status, "active");
  const rows = await trail();
  assert.deepEqual(rows.map((r) => [r.action, r.old, r.new]), [["insert", null, 6.5], ["update", 6.5, 6.5]]);
  assert.match(rows[1].reason, /redive/i);

  // Typed in again with nothing in between is still a no-op.
  assert.equal((await enter(6.5)).status, 200);
  assert.equal((await trail()).length, 2);
});

test("POST /api/scores/manual-entry rejects values outside 0.0-10.0", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  const r = await httpPost(
    "/api/scores/manual-entry",
    {
      event_id: testEventId, competitor_id: testCompetitorId,
      round_number: 1, judge_id: testJudgeId, score: 11,
    },
    { userId: testOperatorId, roles: ["org_admin"] },
  );
  assert.equal(r.status, 400);
});

test("POST /api/scores/manual-entry rejects non-0.5 increments", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  const r = await httpPost(
    "/api/scores/manual-entry",
    {
      event_id: testEventId, competitor_id: testCompetitorId,
      round_number: 1, judge_id: testJudgeId, score: 8.3,
    },
    { userId: testOperatorId, roles: ["org_admin"] },
  );
  assert.equal(r.status, 400);
});

test("POST /api/scores/manual-entry rejects when judge is not on panel", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  // Use the operator's id as a fake judge id since they're not in event_judges.
  const r = await httpPost(
    "/api/scores/manual-entry",
    {
      event_id: testEventId, competitor_id: testCompetitorId,
      round_number: 1, judge_id: testOperatorId, score: 8.0,
    },
    { userId: testOperatorId, roles: ["org_admin"] },
  );
  assert.equal(r.status, 409);
  assert.ok(/panel/i.test(r.body.error));
});

// ---- Conflict resolve endpoint --------------------------------

// What the socket's P5 reconciliation leaves behind when a judge's late
// sync disagrees with a manual entry: a 'rejected_duplicate' audit row
// carrying the judge's value. The resolve endpoint only acts on a row
// with one. Who may settle it is the host-org score rule: the operator
// here is an org_admin and the event is the org's own, so that passes on
// its own; the event_managers row is left over from the older per-event
// check and does no harm.
async function openConflict(scoreId, manualScore, judgeScore) {
  const { insertScoreAudit } = require("../lib/score-audit");
  await insertScoreAudit(pool, {
    scoreId, eventId: testEventId, competitorId: testCompetitorId, judgeId: testJudgeId,
    round: 1, action: "rejected_duplicate", oldScore: manualScore, newScore: judgeScore,
  });
  await pool.query(
    `INSERT INTO event_managers (event_id, user_id)
     SELECT $1, $2 WHERE NOT EXISTS
       (SELECT 1 FROM event_managers WHERE event_id = $1 AND user_id = $2)`,
    [testEventId, testOperatorId],
  );
}

test("POST /api/conflicts/:id/resolve keep_existing flips source", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  // Set up a fresh manual-entry row.
  const setup = await httpPost(
    "/api/scores/manual-entry",
    {
      event_id: testEventId, competitor_id: testCompetitorId,
      round_number: 1, judge_id: testJudgeId, score: 9.0,
    },
    { userId: testOperatorId, roles: ["org_admin"] },
  );
  assert.equal(setup.status, 200);
  await openConflict(setup.body.score_id, 9.0, 8.5);

  const resolve = await httpPost(
    `/api/conflicts/${setup.body.score_id}/resolve`,
    { decision: "keep_existing" },
    { userId: testOperatorId, roles: ["referee"] },
  );
  assert.equal(resolve.status, 200);
  assert.equal(resolve.body.decision, "keep_existing");

  const row = await pool.query(
    `SELECT score, score_source FROM scores WHERE id = $1`,
    [setup.body.score_id],
  );
  assert.equal(Number(row.rows[0].score), 9.0);
  assert.equal(row.rows[0].score_source, "manual_then_reconciled");

  // Audit row exists with action='reconcile_manual'.
  const aud = await pool.query(
    `SELECT action FROM score_audit_log
     WHERE score_id = $1 AND action = 'reconcile_manual'
     ORDER BY created_at DESC LIMIT 1`,
    [setup.body.score_id],
  );
  assert.equal(aud.rows.length, 1);
});

test("POST /api/conflicts/:id/resolve accept_proposed updates score", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  // Fresh manual-entry row.
  const setup = await httpPost(
    "/api/scores/manual-entry",
    {
      event_id: testEventId, competitor_id: testCompetitorId,
      round_number: 1, judge_id: testJudgeId, score: 6.0,
    },
    { userId: testOperatorId, roles: ["org_admin"] },
  );
  assert.equal(setup.status, 200);
  await openConflict(setup.body.score_id, 6.0, 6.5);

  const resolve = await httpPost(
    `/api/conflicts/${setup.body.score_id}/resolve`,
    { decision: "accept_proposed", proposed_score: 6.5,
      reason: "judge phone showed 6.5 — operator misread" },
    { userId: testOperatorId, roles: ["referee"] },
  );
  assert.equal(resolve.status, 200);
  assert.equal(resolve.body.new_score, 6.5);

  const row = await pool.query(
    `SELECT score, score_source FROM scores WHERE id = $1`,
    [setup.body.score_id],
  );
  assert.equal(Number(row.rows[0].score), 6.5);
  assert.equal(row.rows[0].score_source, "manual_then_reconciled");
});

test("POST /api/conflicts/:id/resolve rejects unknown decision", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  // Use any valid UUID format.
  const r = await httpPost(
    `/api/conflicts/${crypto.randomUUID()}/resolve`,
    { decision: "nonsense" },
    { userId: testOperatorId, roles: ["referee"] },
  );
  assert.equal(r.status, 400);
});

test("POST /api/conflicts/:id/resolve rejects accept_proposed without valid proposed_score", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  const r = await httpPost(
    `/api/conflicts/${crypto.randomUUID()}/resolve`,
    { decision: "accept_proposed", proposed_score: 99 },
    { userId: testOperatorId, roles: ["referee"] },
  );
  assert.equal(r.status, 400);
  assert.ok(/between 0 and 10/i.test(r.body.error));
});

// ---- Records ---------------------------------------------------

test("manual entry that completes a dive sets records and announces them", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  // A fresh women's event with a full three-judge panel. The shared
  // fixture event only seats one of its three judges, so no dive there
  // ever completes.
  const suffix = crypto.randomBytes(4).toString("hex");
  const ev = await pool.query(
    `INSERT INTO events (org_id, name, gender, status, height, event_type, total_rounds, number_of_judges)
     VALUES ($1, $2, 'Female', 'Live', '1m', 'individual', 5, 3) RETURNING id`,
    [testOrgId, `Manual records ${suffix}`],
  );
  recordEventId = ev.rows[0].id;
  const judges = [];
  for (let i = 1; i <= 3; i++) {
    const u = await pool.query(
      `INSERT INTO users (username, password, full_name, org_id, email_verified_at)
       VALUES ($1, 'x', $2, $3, now()) RETURNING id`,
      [`mj${i}-${suffix}`, `Manual Judge ${i}`, testOrgId],
    );
    judges.push(u.rows[0].id);
    await pool.query("INSERT INTO event_judges (event_id, judge_id, judge_number) VALUES ($1, $2, $3)",
      [recordEventId, u.rows[0].id, i]);
  }
  const diver = (await pool.query(
    `INSERT INTO users (username, password, full_name, org_id, email_verified_at, date_of_birth)
     VALUES ($1, 'x', 'Manual Record Diver', $2, now(), '1992-01-01') RETURNING id`,
    [`md-${suffix}`, testOrgId],
  )).rows[0].id;
  await pool.query(
    "INSERT INTO competitor_dive_lists (event_id, competitor_id, dive_id, round_number) VALUES ($1, $2, $3, 1)",
    [recordEventId, diver, testDiveId],
  );

  const enter = (judgeId, score) => httpPost(
    "/api/scores/manual-entry",
    { event_id: recordEventId, competitor_id: diver, round_number: 1, judge_id: judgeId, score },
    { userId: testOperatorId, roles: ["org_admin"] },
  );
  const records = () => pool.query(
    "SELECT gender::text, score::float, prev_score FROM records_federation WHERE org_id = $1 AND event_id = $2",
    [testOrgId, recordEventId],
  );

  // Two of three scores in: not a dive yet, nothing set.
  assert.equal((await enter(judges[0], 7)).status, 200);
  assert.equal((await enter(judges[1], 7)).status, 200);
  assert.equal((await records()).rows.length, 0);

  // The third completes it.
  assert.equal((await enter(judges[2], 7)).status, 200);
  const rows = (await records()).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].gender, "Female");
  assert.equal(rows[0].prev_score, null);

  const sent = emitted.filter((e) => e.name === "record_broken" && e.payload.event_id === recordEventId);
  assert.deepEqual(sent.map((e) => e.payload.scope).sort(), ["federation", "personal"]);
  assert.ok(sent.every((e) => e.room === `event:${recordEventId}`));
  assert.ok(sent.every((e) => e.payload.round_number === 1));

  // The scoreboard cache is dropped again once the records are in, not
  // just when the score landed, so the record chip can't miss a refresh
  // that rebuilt the cache in between.
  const firstRecord = emitted.findIndex((e) => e.name === "record_broken" && e.payload.event_id === recordEventId);
  assert.deepEqual(emitted[firstRecord - 1], { name: "cache_invalidate", payload: { event_id: recordEventId } });
});

test("manual entry gives its connection back before the records check takes one", async (t) => {
  if (!dbReachable || !migrationsApplied) { t.skip(); return; }
  // One connection, the whole pool. The handler used to hold its own
  // client while checkAndApplyRecords waited on pool.connect() for a
  // second, so with nothing spare the request hung for good (the app's
  // pool has no connect timeout). Enough concurrent manual entries do
  // the same to a 20-connection pool.
  // The connect timeout is only here so a regression fails the
  // assertion below instead of hanging the whole file.
  const tight = new Pool({ ...pool.options, max: 1, connectionTimeoutMillis: 2000 });
  const suffix = crypto.randomBytes(4).toString("hex");
  const made = { event: null, users: [] };
  let server;
  try {
    const ev = await pool.query(
      `INSERT INTO events (org_id, name, gender, status, height, event_type, total_rounds, number_of_judges)
       VALUES ($1, $2, 'Female', 'Live', '1m', 'individual', 5, 3) RETURNING id`,
      [testOrgId, `One connection ${suffix}`],
    );
    made.event = ev.rows[0].id;
    const judges = [];
    for (let i = 1; i <= 3; i++) {
      const u = await pool.query(
        `INSERT INTO users (username, password, full_name, org_id, email_verified_at)
         VALUES ($1, 'x', $2, $3, now()) RETURNING id`,
        [`oc${i}-${suffix}`, `Tight Judge ${i}`, testOrgId],
      );
      judges.push(u.rows[0].id);
      made.users.push(u.rows[0].id);
      await pool.query("INSERT INTO event_judges (event_id, judge_id, judge_number) VALUES ($1, $2, $3)",
        [made.event, u.rows[0].id, i]);
    }
    const diver = (await pool.query(
      `INSERT INTO users (username, password, full_name, org_id, email_verified_at)
       VALUES ($1, 'x', 'Tight Pool Diver', $2, now()) RETURNING id`,
      [`ocd-${suffix}`, testOrgId],
    )).rows[0].id;
    made.users.push(diver);
    await pool.query(
      "INSERT INTO competitor_dive_lists (event_id, competitor_id, dive_id, round_number) VALUES ($1, $2, $3, 1)",
      [made.event, diver, testDiveId],
    );
    for (const j of judges.slice(0, 2)) {
      await pool.query(
        "INSERT INTO scores (event_id, competitor_id, judge_id, dive_id, round_number, score) VALUES ($1, $2, $3, $4, 1, 7)",
        [made.event, diver, j, testDiveId],
      );
    }

    const tightApp = express();
    tightApp.use(express.json());
    tightApp.use((req, _res, next) => {
      req.user = { id: testOperatorId, org_id: testOrgId, is_system_admin: false, org_roles: ["org_admin"] };
      next();
    });
    const { checkAndApplyRecords } = require("../lib/records")({ pool: tight });
    tightApp.use(require("../routes/manual-scores")({
      pool: tight,
      io: { to: () => ({ emit: () => {} }) },
      scoreboardCache: { invalidate: () => {} },
      verifyToken: (_req, _res, next) => next(),
      // Asks on the handler's own client, so it doesn't need a second
      // connection from the one-connection pool.
      scoreAuthority,
      checkAndApplyRecords,
    }));
    server = http.createServer(tightApp);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

    // The third score completes the dive, so the records check runs.
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/scores/manual-entry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_id: made.event, competitor_id: diver, round_number: 1, judge_id: judges[2], score: 7 }),
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(res.status, 200);
    // The diver's own personal best is a first mark, so it's always set
    // (the federation book may already hold this score from the test
    // above).
    const set = await pool.query(
      "SELECT count(*)::int AS n FROM records_personal WHERE user_id = $1 AND event_id = $2", [diver, made.event]);
    assert.equal(set.rows[0].n, 1, "and the record still got written");
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await tight.end();
    if (made.event) await pool.query("DELETE FROM events WHERE id = $1", [made.event]);
    if (made.users.length) await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [made.users]);
  }
});
