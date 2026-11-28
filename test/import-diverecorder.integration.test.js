// Exercise the incremental importer with fixture pages and a real database.
const { readFileSync } = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Client } = require("pg");
const { importArchive } = require("../lib/diverecorder-import");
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
