// Exercise anonymous game posts on a temporary board, isolated
// from any other tests or players using the local test server.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { Client } = require("pg");
const { once } = require("node:events");
require("dotenv").config({ quiet: true });

test("The game switch gates both reads and replay-checked personal bests", async (t) => {
  require("./support/test-db").assertTestDatabase();
  const createScores = require("../routes/game-scores");
  const db = new Client(
    process.env.DATABASE_URL || {
      database: process.env.DB_DATABASE || process.env.PGDATABASE,
      user: process.env.DB_USER,
      host: process.env.DB_HOST,
      password: process.env.DB_PASSWORD,
      port: process.env.DB_PORT,
    },
  );
  try {
    await db.connect();
  } catch (error) {
    return t.skip(error.message);
  }
  t.after(() => db.end());
  await db.query("CREATE TEMP TABLE game_board_scores (LIKE public.game_board_scores INCLUDING ALL)");
  let enabled = false;
  const app = express();
  app.use(express.json());
  let time = "2027-01-31T23:59:59Z"; // Sunday
  let admin = false;
  app.use(
    createScores({
      pool: db,
      gate: (req, res, next) => (enabled ? next() : res.sendStatus(503)),
      now: () => new Date(time),
      verifyToken: (_req, _res, next) => next(),
      requireSystemAdmin: (_req, res, next) => (admin ? next() : res.sendStatus(403)),
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port + "/api/game/high-scores/";
  const post = (body) =>
    fetch(url + "w3", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal((await fetch(url + "w3")).status, 503);
  assert.equal((await post({})).status, 503);
  enabled = true;
  const { demonstration, replayVersion } = await import("../src/game/replay.js");
  const { events } = await import("../src/game/lists.js");
  const body = {
    removalKey: "a".repeat(64),
    initials: "DIV",
    version: replayVersion,
    total: 41520,
    dives: events.w3.preset.map((code) => ({ code, inputs: demonstration(3, code).log.inputs })),
  };
  assert.equal((await fetch(url + "bad")).status, 400);
  assert.equal((await post({ ...body, total: 99999 })).status, 400);
  assert.equal((await post({ ...body, initials: "<!>" })).status, 400);
  assert.equal((await post({ ...body, initials: "TOOLONG" })).status, 400);
  assert.deepEqual(await (await fetch(url + "w3")).json(), { scores: [] });
  const less = structuredClone(body);
  less.dives[0] = { code: "405B", inputs: [], timeout: true };
  less.total -= 8250;
  const send = async (entry) => {
    const res = await post(entry);
    assert.equal(res.status, 200);
    return res.json();
  };
  assert.equal((await send(less)).posted, true);
  assert.equal((await send(body)).posted, true);
  assert.equal((await send(less)).posted, false);
  const result = await send(body);
  assert.equal(result.posted, false);
  const [first] = result.scores;
  assert.deepEqual(first, { id: first.id, initials: "DIV", total: 41520 });
  const read = async (period) => (await (await fetch(url + "w3?period=" + period)).json()).scores;
  assert.deepEqual(await read("weekly"), [first]);
  assert.deepEqual(await read("monthly"), [first]);
  assert.equal((await fetch(url + "w3?period=invalid")).status, 400);
  assert.equal((await post({ ...body, fullName: "Any Name" })).status, 400);
  assert.equal((await post({ ...body, nickname: "Both" })).status, 400);
  assert.equal((await post({ ...body, removalKey: undefined })).status, 400);
  assert.equal((await post({ ...body, initials: "FCK" })).status, 400);
  const named = { ...body, initials: undefined, nickname: "PikeMaster" };
  for (const nickname of [
    "",
    "Two Names",
    "123",
    "a@b.com",
    "a.b",
    "<b>Sky</b>",
    "x".repeat(17),
    "Ann\nLee",
    "Ann\u202eLee",
    "f_u_c_k",
    "Sh1t",
    "ADMIN",
    999,
  ]) {
    assert.equal((await post({ ...named, nickname })).status, 400, nickname);
  }

  time = "2027-02-01T00:00:00Z";
  assert.deepEqual(await read("weekly"), []);
  assert.deepEqual(await read("monthly"), []);
  assert.equal((await send(less)).posted, true);
  assert.equal((await read("weekly"))[0].total, less.total);
  assert.equal((await read("monthly"))[0].total, less.total);
  assert.deepEqual(await read("all"), [first]);
  time = "2027-02-08T00:00:00Z";
  assert.deepEqual(await read("weekly"), []);
  assert.equal((await read("monthly"))[0].total, less.total);
  time = "2027-03-31T23:59:00Z";
  await send(less);
  time = "2027-04-01T00:00:00Z";
  assert.deepEqual(await read("monthly"), []);
  assert.equal((await read("weekly"))[0].total, less.total);
  assert.equal((await send(named)).posted, true);
  assert.equal((await send({ ...named, nickname: "PIKEMASTER" })).posted, false);
  const row = (await read("all")).find((s) => s.nickname);
  assert.deepEqual(row, { id: row.id, nickname: "PikeMaster", total: 41520 });
  const other = "b".repeat(64);
  const action = (path, data, method = "POST") =>
    fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  const mine = async (removalKey) => (await (await action(url + "w3/mine", { removalKey })).json()).scores;
  const remove = (id, removalKey, event = "w3") => action(url + event + "/" + id, { removalKey }, "DELETE");
  assert.deepEqual(await mine(other), []);
  assert.equal((await remove(row.id, other)).status, 404);
  assert.equal((await remove(row.id, body.removalKey, "m3")).status, 404);
  assert.equal((await remove(row.id, undefined)).status, 400);
  assert.equal(
    (await send({ ...less, initials: undefined, nickname: "PIKEMASTER", removalKey: other })).posted,
    true,
  );
  assert.equal((await read("all")).length, 2);
  assert.equal((await remove(row.id, body.removalKey)).status, 204);
  for (const period of ["all", "weekly", "monthly"]) {
    const board = await read(period);
    assert.ok(!board.some((r) => r.id === row.id));
    assert.equal(board.find((r) => r.nickname)?.total, less.total);
  }
  assert.deepEqual(await mine(body.removalKey), [first]);
  const reports = new URL("/api/admin/game-reports", url).href;
  const flag = () => action(url + "w3/" + first.id + "/report", {});
  assert.equal((await flag()).status, 204);
  assert.equal((await flag()).status, 204);
  assert.equal((await fetch(reports)).status, 403);
  const review = (choice) => action(reports + "/" + first.id, { action: choice });
  assert.equal((await review("remove")).status, 403);
  admin = true;
  assert.deepEqual((await (await fetch(reports)).json()).reports, [{ ...first, event: "w3" }]);
  assert.equal((await review("keep")).status, 200);
  assert.deepEqual((await (await fetch(reports)).json()).reports, []);
  assert.equal((await review("remove").then((r) => r.json())).resolved, false);
  await flag();
  assert.equal((await review("remove")).status, 200);
  assert.deepEqual(await mine(body.removalKey), []);
  assert.deepEqual(await (await fetch(url + "m3")).json(), { scores: [] });
  for (let i = 0; i < 11; i++) await send({ ...named, nickname: "Diver" + i });
  assert.equal((await read("weekly")).length, 10);
  assert.equal((await mine(body.removalKey)).length, 11);
  assert.equal((await send({ ...named, nickname: "水花" })).posted, true);
});
