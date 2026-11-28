// Exercise the incremental importer with fixture pages and a real database.
const { readFileSync } = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Client } = require("pg");
const { importArchive, MAX_PARTIAL_IMPORT_ATTEMPTS } = require("../lib/diverecorder-import");
const { applyTestDbDefault, assertTestDatabase } = require("./support/test-db");

require("dotenv").config({ quiet: true });

test("incremental archive sync revisits a meet until its event and diver sheets import", async (t) => {
  applyTestDbDefault();
  assertTestDatabase();
  const db = new Client(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {
    host: process.env.DB_HOST || process.env.PGHOST,
    port: process.env.DB_PORT || process.env.PGPORT,
    database: process.env.DB_DATABASE || process.env.PGDATABASE,
    user: process.env.DB_USER || process.env.PGUSER,
    password: process.env.DB_PASSWORD || process.env.PGPASSWORD,
  });
  try { await db.connect(); } catch (error) {
    await db.end();
    return t.skip(`Postgres unavailable: ${error.message}`);
  }

  const sourceRef = 2147483000;
  const fixtures = path.join(__dirname, "fixtures/diverecorder");
  const eventSheet = readFileSync(path.join(fixtures, "selectsheet.html"), "utf8");
  const diveSheet = readFileSync(path.join(fixtures, "showsheet.html"), "utf8");
  let failedPage = "selectsheet.php";
  async function fetchHtml(url) {
    const page = new URL(url).pathname.split("/").at(-1);
    if (page === failedPage) throw new Error("Source temporarily unavailable");
    if (page === "selectmeet.php") return `<tr><td><a href="selectevent.php?mref=${sourceRef}">Fixture meet</a></td></tr>`;
    if (page === "selectevent.php") return `<a href="selectsheet.php?mref=${sourceRef}&amp;eref=1">Fixture event</a>`;
    if (page === "selectsheet.php") return eventSheet;
    assert.equal(page, "showsheet.php");
    return diveSheet;
  }
  const sync = () => importArchive(db, fetchHtml, { onlyNew: true, countries: [{ nat: "AUS", name: "Australia" }] });
  const isComplete = async () => (await db.query(
    "SELECT import_complete FROM dr_meets WHERE source_mref = $1", [sourceRef],
  )).rows[0].import_complete;

  try {
    await db.query("BEGIN");
    assert.equal((await sync()).meets, 1);
    assert.equal(await isComplete(), false);

    failedPage = "showsheet.php";
    assert.equal((await sync()).events, 1);
    assert.equal(await isComplete(), false);

    failedPage = null;
    assert.ok((await sync()).dives > 0);
    assert.equal(await isComplete(), true);
    assert.equal((await sync()).skipped, 1);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});

// The two below share the first test's fixtures but not its source: one
// meet whose pages can be made to fail or come back empty.
async function connect(t) {
  applyTestDbDefault();
  assertTestDatabase();
  const db = new Client(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {
    host: process.env.DB_HOST || process.env.PGHOST,
    port: process.env.DB_PORT || process.env.PGPORT,
    database: process.env.DB_DATABASE || process.env.PGDATABASE,
    user: process.env.DB_USER || process.env.PGUSER,
    password: process.env.DB_PASSWORD || process.env.PGPASSWORD,
  });
  try { await db.connect(); } catch (error) {
    await db.end();
    t.skip(`Postgres unavailable: ${error.message}`);
    return null;
  }
  return db;
}

function fixtureSource(sourceRef) {
  const fixtures = path.join(__dirname, "fixtures/diverecorder");
  const eventSheet = readFileSync(path.join(fixtures, "selectsheet.html"), "utf8");
  const diveSheet = readFileSync(path.join(fixtures, "showsheet.html"), "utf8");
  const source = { failedPage: null, noEvents: false };
  source.fetchHtml = async (url) => {
    const page = new URL(url).pathname.split("/").at(-1);
    if (page === source.failedPage) throw new Error("Not found at the source");
    if (page === "selectmeet.php") return `<tr><td><a href="selectevent.php?mref=${sourceRef}">Fixture meet</a></td></tr>`;
    if (page === "selectevent.php") {
      return source.noEvents ? "<p>No events yet</p>" : `<a href="selectsheet.php?mref=${sourceRef}&amp;eref=1">Fixture event</a>`;
    }
    return page === "selectsheet.php" ? eventSheet : diveSheet;
  };
  return source;
}

const AUS = [{ nat: "AUS", name: "Australia" }];

test("incremental sync leaves a partly imported meet alone after its tries; a full import goes back to it", async (t) => {
  const db = await connect(t);
  if (!db) return;
  const sourceRef = 2147483001;
  const source = fixtureSource(sourceRef);
  const sync = (onlyNew = true) => importArchive(db, source.fetchHtml, { onlyNew, countries: AUS });
  const row = async () => (await db.query(
    "SELECT import_complete, import_attempts FROM dr_meets WHERE source_mref = $1", [sourceRef],
  )).rows[0];

  try {
    await db.query("BEGIN");
    // One diver sheet that never loads.
    source.failedPage = "showsheet.php";
    for (let i = 1; i <= MAX_PARTIAL_IMPORT_ATTEMPTS; i++) {
      assert.equal((await sync()).meets, 1, `try ${i} still goes back`);
      assert.deepEqual(await row(), { import_complete: false, import_attempts: i });
    }
    const log = [];
    const after = await importArchive(db, source.fetchHtml, { onlyNew: true, countries: AUS, log: (line) => log.push(line) });
    assert.equal(after.meets, 0);
    assert.equal(after.skipped, 1);
    assert.ok(log.some((line) => /leaving 1 partly imported meet\(s\) alone/.test(line)), log.join("\n"));
    assert.ok(log.some((line) => /onlyNew: 0 already imported, 0 to import/.test(line)), "a given-up meet isn't counted as imported");

    // The sysadmin's full import isn't held back by the count, and a meet
    // that finally completes starts from zero again.
    assert.equal((await sync(false)).meets, 1);
    assert.equal((await row()).import_attempts, MAX_PARTIAL_IMPORT_ATTEMPTS + 1);
    source.failedPage = null;
    assert.ok((await sync(false)).dives > 0);
    assert.deepEqual(await row(), { import_complete: true, import_attempts: 0 });
    assert.equal((await sync()).skipped, 1);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});

test("a meet with no events listed yet is checked on every sync and never used up", async (t) => {
  const db = await connect(t);
  if (!db) return;
  const sourceRef = 2147483002;
  const source = fixtureSource(sourceRef);
  const sync = () => importArchive(db, source.fetchHtml, { onlyNew: true, countries: AUS });
  const row = async () => (await db.query(
    "SELECT import_complete, import_attempts FROM dr_meets WHERE source_mref = $1", [sourceRef],
  )).rows[0];

  try {
    await db.query("BEGIN");
    source.noEvents = true;
    for (let i = 0; i < MAX_PARTIAL_IMPORT_ATTEMPTS + 2; i++) {
      assert.equal((await sync()).meets, 1);
      assert.deepEqual(await row(), { import_complete: false, import_attempts: 0 });
    }
    // The events turn up late, and the next sync takes them.
    source.noEvents = false;
    assert.ok((await sync()).dives > 0);
    assert.equal((await row()).import_complete, true);

    // Nor does a run that can't even read the event list use up a try.
    await db.query("UPDATE dr_meets SET import_complete = false WHERE source_mref = $1", [sourceRef]);
    source.failedPage = "selectevent.php";
    assert.equal((await sync()).meets, 1);
    assert.deepEqual(await row(), { import_complete: false, import_attempts: 0 });
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
