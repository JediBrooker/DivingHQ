// Exercise anonymous game posts on a transaction-local board, isolated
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
  await db.query("CREATE TEMP TABLE game_high_scores (LIKE public.game_high_scores INCLUDING ALL)");
  let enabled = false;
  const app = express();
  app.use(express.json());
  app.use(createScores({ pool: db, gate: (req, res, next) => (enabled ? next() : res.sendStatus(503)) }));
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
  assert.deepEqual(await send(body), { posted: false, scores: [{ initials: "DIV", total: 41520 }] });
  const named = { ...body, initials: undefined, fullName: "  Zoë   O’Neill-Smith  " };
  for (const fullName of [
    "   ",
    "123",
    "a@b.com",
    "<b>Sky</b>",
    "x".repeat(65),
    "Ann\nLee",
    "Ann\u202eLee",
    999,
  ]) {
    assert.equal((await post({ ...named, fullName })).status, 400);
  }
  assert.equal((await post({ ...body, fullName: "Sky Jones" })).status, 400);
  assert.equal((await send(named)).posted, true);
  const again = await send({ ...less, initials: undefined, fullName: "ZOE\u0308 O’NEILL-SMITH" });
  assert.equal(again.posted, false);
  assert.deepEqual(again.scores, [
    { initials: "DIV", total: 41520 },
    { fullName: "Zoë O’Neill-Smith", total: 41520 },
  ]);
  assert.equal((await send({ ...named, fullName: "林海" })).posted, true);
  await db.query("DELETE FROM game_high_scores WHERE full_name IS NOT NULL");
  await db.query(
    "INSERT INTO game_high_scores(event,initials,total) SELECT 'w3','AA'||chr(65+n),30000+n FROM generate_series(1,11) AS n",
  );
  const { scores } = await (await fetch(url + "w3")).json();
  assert.equal(scores.length, 10);
  assert.equal(scores.at(-1).total, 30003);
  assert.deepEqual(await (await fetch(url + "m3")).json(), { scores: [] });
});
