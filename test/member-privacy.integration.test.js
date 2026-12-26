// Real PostgreSQL and HTTP. Exercise a shared scoreboard cache as both
// a stranger and a guardian, including withdrawal while the event is live.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
require("dotenv").config({ quiet: true });
const secret = randomUUID();
const id = randomUUID();
let pool, client, org, event, other, teen, adult, child, guardian, officer, guest, url, server, mw;
const existing = process.env.TOTP_REQUIRED_FOR_ADMINS;
const one = async (sql, args) => (await client.query(sql, args)).rows[0];
const token = (user) => jwt.sign(user, secret);
async function request(path, user, body, method = body ? "POST" : "GET") {
  const res = await fetch(url + path, {
    method,
    headers: {
      ...(user && { authorization: "Bearer " + token(user) }),
      "content-type": "application/json",
    },
    body: body && JSON.stringify(body),
  });
  return {
    status: res.status,
    data: await res.json().catch(() => null),
    cache: res.headers.get("cache-control"),
  };
}
before(async () => {
  require("./support/test-db").assertTestDatabase();
  pool = new Pool(
    process.env.DATABASE_URL
      ? { connectionString: process.env.DATABASE_URL }
      : {
          database: process.env.DB_DATABASE,
          host: process.env.DB_HOST,
          user: process.env.DB_USER,
          password: process.env.DB_PASSWORD,
          port: process.env.DB_PORT,
        },
  );
  client = await pool.connect();
  await client.query("BEGIN");
  org = (
    await one(
      "INSERT INTO organisations(name,slug,status,country_code) VALUES($1,$1,'active','TST') RETURNING id",
      [id],
    )
  ).id;
  const club = (await one("INSERT INTO clubs(name,short_code,org_id) VALUES ('Private Club','PVT',$1) RETURNING id", [org])).id;
  async function person(name, age) {
    const u = await one(
      `INSERT INTO users(username,full_name,date_of_birth,org_id,club_id)
      VALUES ($1,$2,current_date - make_interval(years=>$3),$4,$5) RETURNING id,org_id,token_version AS tv`,
      [name + id, name, age, org, club],
    );
    return { ...u, org_roles: [] };
  }
  adult = await person("Adult", 29);
  child = await person("PrivateChild", 14);
  teen = await person("PrivateTeen", 17);
  guest = await person("NoDate", null);
  guardian = await person("Carer", 42);
  officer = await person("Official", 40);
  await client.query("INSERT INTO club_admins(user_id,org_id,club_id) VALUES ($1,$2,$3)", [
    officer.id,
    org,
    club,
  ]);
  await client.query(
    "INSERT INTO guardians(guardian_user_id,dependent_user_id,org_id,status) VALUES ($1,$2,$3,'approved')",
    [guardian.id, child.id, org],
  );
  for (const name of ["First", "Second"]) {
    const e = await one(
      "INSERT INTO events(name,org_id,gender,number_of_judges,status) VALUES ($1,$2,'Mixed',5,'Live') RETURNING id",
      [name, org],
    );
    if (!event) event = e.id;
    else other = e.id;
    await client.query(
      `INSERT INTO competitor_dive_lists(event_id,competitor_id,partner_id,round_number)
      VALUES ($1,$2,$3,1),($1,$4,NULL,1),($1,$5,NULL,1)`,
      [e.id, child.id, teen.id, adult.id, guest.id],
    );
  }
  process.env.TOTP_REQUIRED_FOR_ADMINS = "true";
  const app = express();
  app.use(express.json());
  // All reads share a rollback-only connection, so serialise parallel
  // scoreboard queries instead of using pg's deprecated client queue.
  let tail = Promise.resolve();
  const db = {
    query(...args) {
      const result = tail.then(() => client.query(...args));
      tail = result.catch(() => {});
      return result;
    },
  };
  mw = require("../lib/middleware")({ pool: db, JWT_SECRET: secret });
  app.get("/api/auth/2fa/status", mw.verifyToken, (_req, res) => res.json({ ok: true }));
  app.get("/api/admin-test", mw.verifyToken, (_req, res) => res.json({ ok: true }));
  app.get("/api/view", mw.optionalAuth, (req, res) => res.json({ user: req.user?.id || null }));
  const cache = require("../lib/scoreboard-cache")();
  app.use(require("../routes/scoreboard")({ pool: db, optionalAuth: mw.optionalAuth, scoreboardCache: cache }));
  app.use(require("../routes/pdf")({ pool: db, optionalAuth: mw.optionalAuth }));
  app.use(require("../routes/archive")({ pool: db }));
  app.use(
    require("../routes/privacy")({
      pool: db,
      verifyToken: mw.verifyToken,
      requireSystemAdmin: mw.requireSystemAdmin,
    }),
  );
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  url = "http://127.0.0.1:" + server.address().port;
});
after(async () => {
  if (existing == null) delete process.env.TOTP_REQUIRED_FOR_ADMINS;
  else process.env.TOTP_REQUIRED_FOR_ADMINS = existing;
  if (server) await new Promise((r) => server.close(r));
  if (client) {
    await client.query("ROLLBACK");
    client.release();
  }
  await pool?.end();
});

test("club administrators need enrolment, including sockets, but keep the setup route", async () => {
  assert.equal((await request("/api/auth/2fa/status", officer)).status, 200);
  assert.equal((await request("/api/admin-test", adult)).status, 200);
  assert.equal((await request("/api/admin-test", officer)).data.code, "totp_required");
  assert.equal((await request("/api/view", officer)).data.user, null);
  assert.equal(await mw.sessionClaimsForSocket(officer), null);
  assert.equal(await mw.refreshSocketSession({ userId: officer.id, userTokenVersion: officer.tv }), false);
  await client.query("UPDATE users SET totp_enabled_at=now() WHERE id=$1", [officer.id]);
  mw.invalidateTokenVersion(officer.id);
  assert.equal((await request("/api/admin-test", officer)).status, 200);
  assert.equal((await mw.sessionClaimsForSocket(officer)).id, officer.id);
});
const board = (eventId) => request("/api/scoreboard/" + eventId);
test("named juniors show their club and meet code without profile links, unknown ages show neither", async () => {
  const first = await board(event);
  assert.equal(first.status, 200);
  assert.equal(first.data.upcoming.length, 3);
  assert.ok(first.data.upcoming.some((r) => r.full_name === "Adult"));
  const encoded = JSON.stringify(first.data);
  for (const field of ["NoDate", child.id, teen.id, guest.id])
    assert.ok(!encoded.includes(field), field);
  const pair = first.data.upcoming.find((r) => r.partner_name);
  assert.equal(pair.full_name, "PrivateChild");
  assert.equal(pair.partner_name, "PrivateTeen");
  assert.equal(pair.club_name, "Private Club");
  assert.equal(pair.country_code, "TST");
  assert.equal(pair.partner_country, "TST");
  const masked = first.data.upcoming.find(r => r.full_name.startsWith("Diver "));
  assert.equal(masked.club_name, null);
  assert.equal(masked.country_code, null);
  assert.notEqual(
    pair.competitor_id,
    (await board(other)).data.upcoming.find((r) => r.partner_name).competitor_id,
  );
  assert.match(first.cache, /no-store/);
});
test("only scoreboards show the approved entry club, including on replays and venue displays", async () => {
  const { publicRows, spectatorPacket } = require("../lib/result-privacy");
  const { buildScoreboardState } = require("../lib/venue-state");
  const active = {
    competitor_id: child.id, round_number: 1, diverName: "Old",
    club_name: "Stale Club", club_code: "OLD", country_code: "OLD", partner_country: "OLD",
  };
  const replay = () => spectatorPacket(client, event, "state_update", active);
  await client.query("SAVEPOINT club_change");
  try {
    const meet = await one("INSERT INTO meets(org_id,name,represent_as) VALUES ($1,'Club Cup','club') RETURNING id", [org]);
    await client.query("UPDATE events SET meet_id=$1 WHERE id=$2", [meet.id, event]);
    const partnerClub = await one("INSERT INTO clubs(org_id,name,short_code) VALUES ($1,'Bay Diving','BAY') RETURNING id", [org]);
    await client.query("UPDATE competitor_dive_lists SET partner_rep_club_id=$1 WHERE event_id=$2 AND partner_id=$3",
      [partnerClub.id, event, teen.id]);
    await client.query("UPDATE users SET club_id=NULL WHERE id=$1", [child.id]);
    const displayed = await replay();
    assert.equal(displayed.club_name, "Private Club");
    assert.equal(displayed.club_code, "PVT");
    assert.equal(displayed.country_code, "PVT");
    assert.equal(displayed.partner_country, "BAY");
    const venue = await buildScoreboardState({ pool: client, eventId: event, activePayload: active });
    assert.equal(venue.active_diver.club_code, "PVT");
    const [exported] = await publicRows(client, event, [active]);
    assert.equal(exported.club_name, null);
    assert.equal(exported.club_code, null);
    await client.query("UPDATE clubs SET status='pending' WHERE org_id=$1", [org]);
    const pending = await replay();
    assert.equal(pending.club_name, null);
    assert.equal(pending.club_code, null);
    assert.equal(pending.country_code, "TST");
    assert.equal(pending.partner_country, "TST");
    assert.equal((await board(event)).data.upcoming.find(r => r.partner_id).club_name, null);
  } finally {
    await client.query("ROLLBACK TO club_change");
  }
});
test("a linked parent can hide a child across completed results without affecting live scores", async () => {
  const path = "/api/privacy/history/" + child.id;
  const hide = { hidden: true };
  const restore = { hidden: false, acknowledged: true };
  for (const outsider of [guest, adult, teen, officer])
    assert.equal((await request(path, outsider, hide, "PUT")).status, 403);
  assert.equal((await request(path, guardian, { hidden: "false" }, "PUT")).status, 400);
  assert.equal((await request(path, guardian, hide, "PUT")).status, 200);
  const people = (await request("/api/privacy", guardian)).data.people;
  assert.equal(people.find(p => p.id === child.id).history_hidden, true);
  const pair = async (id) => (await board(id)).data.upcoming.find(row => row.partner_id);
  assert.equal((await pair(event)).full_name, "PrivateChild");
  assert.equal((await pair(event)).club_name, "Private Club");
  const { spectatorPacket } = require("../lib/result-privacy");
  const active = { competitor_id: child.id, partner_id: teen.id, round_number: 1, diverName: "Old", partner_name: "Old" };
  assert.equal((await spectatorPacket(client, event, "state_update", active)).diverName, "PrivateChild");
  await client.query("UPDATE events SET status='Completed' WHERE id=$1", [event]);
  const past = await pair(event);
  assert.match(past.full_name, /^Diver [A-F0-9]{6}$/);
  assert.equal(past.partner_name, "PrivateTeen");
  assert.equal(past.club_name, null);
  assert.equal(past.country_code, null);
  assert.equal(past.partner_country, "TST");
  assert.equal((await spectatorPacket(client, event, "state_update", active)).diverName, past.full_name);
  assert.equal((await pair(other)).full_name, "PrivateChild");
  await client.query("UPDATE events SET status='Completed' WHERE id=$1", [other]);
  assert.notEqual((await pair(other)).full_name, past.full_name);
  assert.equal((await request(path, guardian, { hidden: false }, "PUT")).status, 400);
  assert.equal((await request(path, guardian, restore, "PUT")).status, 200);
  assert.equal((await pair(other)).full_name, "PrivateChild");
  assert.equal((await request("/api/privacy/history/" + teen.id, teen, hide, "PUT")).status, 200);
  assert.match((await pair(other)).partner_name, /^Diver /);
  assert.equal((await pair(other)).partner_country, null);
  assert.equal((await pair(other)).club_name, "Private Club");
  assert.equal((await pair(other)).full_name, "PrivateChild");
  assert.equal((await request("/api/privacy/history/" + teen.id, teen, restore, "PUT")).status, 200);
  await client.query("UPDATE events SET legacy_result_privacy=true WHERE id=ANY($1::uuid[])", [[event,other]]);
  assert.match((await pair(event)).full_name, /^Diver /);
});

test("only the approved parent can authorise a 14-year-old, and the child can withdraw immediately", async () => {
  const path = "/api/privacy/results/" + event + "/" + child.id;
  const yes = { publish: true, acknowledged: true };
  assert.equal((await request(path, adult, yes, "PUT")).status, 403);
  assert.equal((await request(path, child, yes, "PUT")).status, 403);
  assert.equal((await request(path, guardian, { publish: true }, "PUT")).status, 400);
  assert.equal((await request(path, guardian, yes, "PUT")).status, 200);
  const earlier = (await board(event)).data.upcoming.find(row => row.partner_id);
  assert.equal(earlier.club_name, null, "earlier permission was for the name alone");
  assert.equal(earlier.country_code, null);
  const publicResult = JSON.stringify((await board(event)).data);
  assert.match(publicResult, /PrivateChild/);
  assert.doesNotMatch(publicResult, /PrivateTeen/);
  assert.doesNotMatch(JSON.stringify((await board(other)).data), /PrivateChild/);
  assert.equal((await request(path, child, { publish: false }, "PUT")).status, 200);
  assert.doesNotMatch(JSON.stringify((await board(event)).data), /PrivateChild/);
  assert.equal((await request("/api/privacy/results/" + event + "/" + teen.id, teen, yes, "PUT")).status, 200);
  assert.match(JSON.stringify((await board(event)).data), /PrivateTeen/);
  await client.query("UPDATE events SET status='Live' WHERE id=$1", [event]);
  assert.doesNotMatch(JSON.stringify((await board(event)).data), /PrivateChild/);
});

test("a request to hide results suppresses all events immediately and goes to admin review", async () => {
  const owner = { subject: adult.id, kind: "hide" };
  assert.equal((await request("/api/privacy/requests", guest, owner)).status, 403);
  assert.equal((await request("/api/privacy/requests", adult, owner)).status, 201);
  assert.doesNotMatch(JSON.stringify((await board(event)).data), /Adult/);
  assert.doesNotMatch(JSON.stringify((await board(other)).data), /Adult/);
  assert.equal((await request("/api/admin/privacy", guest)).status, 403);
  await client.query("UPDATE users SET is_system_admin=true WHERE id=$1", [officer.id]);
  mw.invalidateTokenVersion(officer.id);
  const admin = { ...officer, is_system_admin: true };
  const queue = await request("/api/admin/privacy", admin);
  assert.equal(queue.status, 200);
  const entry = queue.data.find((r) => r.subject_id === adult.id);
  assert.ok(entry?.due_at);
  assert.equal(
    (await request("/api/admin/privacy/" + entry.id, admin, { outcome: "completed", notified: true })).status,
    200,
  );
  assert.equal(
    (await request("/api/admin/privacy", admin)).data.some((r) => r.id === entry.id),
    false,
  );
});

test("the public venue feed, start-list and individual PDFs honour a withdrawn decision", async () => {
  const state = await require("../lib/venue-state").buildScoreboardState({
    pool: client,
    eventId: event,
    activePayload: { competitor_id: child.id, round_number: 1 },
  });
  assert.doesNotMatch(JSON.stringify(state), /PrivateChild/);
  assert.notEqual(state.active_diver.competitor_id, child.id);
  const result = await fetch(url + "/api/events/" + event + "/divers/" + child.id + "/score-sheet.pdf");
  assert.doesNotMatch(result.headers.get("content-disposition") || "", /privatechild/i);
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control"), /no-store/);
  const list = await fetch(url + "/api/events/" + event + "/start-list.pdf");
  assert.equal(list.status, 200);
  assert.match(list.headers.get("cache-control"), /no-store/);
});

test("changing details invalidates permission and both live and replayed state protect a junior", async () => {
  await client.query("UPDATE users SET full_name='ChangedTeen' WHERE id=$1", [teen.id]);
  const row = {
    competitor_id: child.id,
    partner_id: teen.id,
    diverName: "PrivateChild",
    full_name: "PrivateChild",
    partner_name: "ChangedTeen",
    club_name: "Private Club",
    round_number: 1,
    event_id: event,
  };
  const live = require("../lib/result-privacy");
  const safe = await live.spectatorPacket(client, event, "state_update", row);
  assert.doesNotMatch(JSON.stringify(safe), /PrivateChild|ChangedTeen|Private Club/);
  assert.equal(safe.competitor_id, (await board(event)).data.upcoming.find((r) => r.partner_id).competitor_id);
  assert.equal(row.full_name, "PrivateChild");
  const ranks = await live.spectatorPacket(client, event, "final_score_announced", {
    event_id: event,
    standings: [row],
  });
  assert.doesNotMatch(JSON.stringify(ranks), /PrivateChild|ChangedTeen/);
});

test("recovery needs a verified match, excludes children and expires", async () => {
  const { recoveryTag, purgeExpired } = require("../lib/member-retention");
  const account = {
    org_id: org,
    email: "return@example.invalid",
    full_name: "Test Adult",
    email_verified_at: new Date(),
    adult: true,
  };
  const tag = recoveryTag(account, secret);
  assert.match(tag, /^[a-f0-9]{64}$/);
  assert.equal(recoveryTag({ ...account, adult: false }, secret), null);
  assert.equal(recoveryTag({ ...account, email_verified_at: null }, secret), null);
  assert.notEqual(tag, recoveryTag({ ...account, email: "other@example.invalid" }, secret));
  await client.query(
    "INSERT INTO result_recovery(user_id,tag,expires_at) VALUES($1,$2,now()-interval '1 day')",
    [guest.id, tag],
  );
  await purgeExpired(client);
  assert.equal(await one("SELECT tag FROM result_recovery WHERE user_id=$1", [guest.id]), undefined);
});

test("private staff receipt is limited to active event officials on a current session", async () => {
  const { officialSockets } = require("../lib/result-privacy");
  const socket = { id: "seat", userId: adult.id, userTokenVersion: adult.tv };
  assert.deepEqual(await officialSockets(client, event, [socket]), []);
  await client.query("INSERT INTO event_judges(event_id,judge_id,judge_number) VALUES($1,$2,1)", [
    event,
    adult.id,
  ]);
  assert.deepEqual(await officialSockets(client, event, [socket]), ["seat"]);
  assert.deepEqual(await officialSockets(client, other, [socket]), []);
  assert.deepEqual(await officialSockets(client, event, [{ ...socket, userTokenVersion: adult.tv - 1 }]), []);
});

test("emergency suppression and verified restoration never revive old permission", async () => {
  const admin = { ...officer, is_system_admin: true };
  const target = "/api/admin/privacy/visibility/" + child.id;
  const consent = "/api/privacy/results/" + event + "/" + child.id;
  assert.equal((await request(consent, guardian, { publish: true, acknowledged: true }, "PUT")).status, 200);
  assert.equal((await request(target, adult, { hidden: true, verified: true }, "PUT")).status, 403);
  assert.equal((await request(target, admin, { hidden: true, verified: true }, "PUT")).status, 200);
  assert.doesNotMatch(JSON.stringify((await board(event)).data), /PrivateChild/);
  assert.equal((await request(target, admin, { hidden: false }, "PUT")).status, 400);
  assert.equal((await request(target, admin, { hidden: false, verified: true }, "PUT")).status, 200);
  assert.doesNotMatch(JSON.stringify((await board(event)).data), /PrivateChild/);
});

test("a link permits care of a junior profile without granting a coach publication rights", async () => {
  const { profileHiddenFrom } = require("../lib/juniors");
  await client.query("UPDATE users SET date_of_birth = current_date - interval '12 years' WHERE id=$1", [
    child.id,
  ]);
  assert.equal(await profileHiddenFrom(client, null, child.id), true);
  assert.equal(await profileHiddenFrom(client, guest, child.id), true);
  assert.equal(await profileHiddenFrom(client, guardian, child.id), false);
  await client.query("INSERT INTO coach_diver_links(coach_id,diver_id,org_id) VALUES ($1,$2,$3)", [
    adult.id,
    child.id,
    org,
  ]);
  assert.equal(await profileHiddenFrom(client, adult, child.id), false);
  const path = "/api/privacy/results/" + event + "/" + child.id;
  const yes = { publish: true, acknowledged: true };
  assert.equal((await request(path, adult, yes, "PUT")).status, 403);
  assert.equal((await request(path, guardian, yes, "PUT")).status, 200);
  await client.query("DELETE FROM guardians WHERE dependent_user_id=$1", [child.id]);
  assert.doesNotMatch(JSON.stringify((await board(event)).data), /PrivateChild/);
  assert.equal(await profileHiddenFrom(client, guardian, child.id), true);
});

test("turning 18 cannot identify a junior partner on a historical result", async () => {
  await client.query("UPDATE users SET date_of_birth=current_date-interval '19 years' WHERE id=$1", [teen.id]);
  await client.query("UPDATE events SET scheduled_at=now()-interval '3 years' WHERE id=$1", [other]);
  const past = (await board(other)).data.upcoming.find((row) => row.partner_id);
  assert.notEqual(past.partner_id, teen.id);
  assert.match(past.partner_name, /^Diver /);
  const current = (await board(event)).data.upcoming.find((row) => row.partner_id);
  assert.equal(current.partner_id, teen.id);
});
