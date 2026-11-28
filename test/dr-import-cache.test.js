// The archive importer keeps every page it fetches on disk so a resumed
// backfill doesn't ask the source for the same result sheets twice. It
// used to keep the listing pages the same way, for good: once a country's
// meet list or a meet's event list was on disk, every later sync read that
// copy and never saw a meet or an event published since.
//
// Nothing here touches the network or the real cache: fetch is mocked and
// the cache goes in a temp dir (deploy.sh runs this suite on the live box).

process.env.DR_IMPORT_DELAY_MS = "0";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  BASE,
  LIST_MAX_AGE_MS,
  createHttpFetcher,
  discoverMeets,
  importMeet,
  importArchive,
} = require("../lib/diverecorder-import");
const { startImport, getImportStatus } = require("../lib/diverecorder-import-runner");

const FIX = path.join(__dirname, "fixtures", "diverecorder");
const AUS = [{ nat: "AUS", name: "Australia" }];
const HOUR = 3600 * 1000;

function tempCache(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dr-cache-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A stand-in for diverecorder.co.uk. `meets` and `events` can grow between
// runs, the way the real lists do, and `hits` counts requests per page.
function fakeSource(t) {
  const eventSheet = fs.readFileSync(path.join(FIX, "selectsheet.html"), "utf8");
  const diveSheet = fs.readFileSync(path.join(FIX, "showsheet.html"), "utf8");
  const source = { meets: [501], events: [], hits: {} };
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(url);
    const page = u.pathname.split("/").at(-1);
    source.hits[page] = (source.hits[page] || 0) + 1;
    let html = diveSheet;
    if (page === "selectmeet.php") {
      html = source.meets.map((m) => `<tr><td><a href="selectevent.php?mref=${m}">Meet ${m}</a></td></tr>`).join("");
    } else if (page === "selectevent.php") {
      const mref = u.searchParams.get("mref");
      html = source.events.length
        ? source.events.map((e) => `<a href="selectsheet.php?mref=${mref}&amp;eref=${e}">Event ${e}</a>`).join("")
        : "<p>No events yet</p>";
    } else if (page === "selectsheet.php") {
      html = eventSheet;
    }
    return { ok: true, status: 200, text: async () => html };
  });
  return source;
}

const noDb = { query: async () => ({ rows: [] }) };
const dryRun = (fetchHtml) => importArchive(noDb, fetchHtml, { dryRun: true, countries: AUS });

test("a later sync sees a meet published since the last one", async (t) => {
  const source = fakeSource(t);
  const fetchHtml = createHttpFetcher({ delayMs: 0, cacheDir: tempCache(t), listMaxAgeMs: 0 });

  assert.equal((await dryRun(fetchHtml)).discovered, 1);
  source.meets.push(502);
  assert.equal((await dryRun(fetchHtml)).discovered, 2);
});

test("a later sync sees events a meet published late, and reads each result sheet once", async (t) => {
  const source = fakeSource(t);
  const fetchHtml = createHttpFetcher({ delayMs: 0, cacheDir: tempCache(t), listMaxAgeMs: 0 });

  assert.equal((await dryRun(fetchHtml)).events, 0);
  source.events.push(1);
  const second = await dryRun(fetchHtml);
  assert.equal(second.events, 1);
  assert.ok(second.dives > 0, "the event's dive sheets were read");

  const sheetsRead = source.hits["showsheet.php"];
  const third = await dryRun(fetchHtml);
  assert.equal(third.dives, second.dives);
  assert.equal(source.hits["showsheet.php"], sheetsRead, "dive sheets come off disk the next time");
  assert.equal(source.hits["selectsheet.php"], 1, "so does the event's result sheet");
  assert.equal(source.hits["selectevent.php"], 3, "the event list is asked for on every run");
});

// Make every page in the cache look as if it was fetched `ms` ago.
function age(cacheDir, ms) {
  const then = new Date(Date.now() - ms);
  for (const f of fs.readdirSync(cacheDir)) fs.utimesSync(path.join(cacheDir, f), then, then);
}

test("a listing page is reused inside its window and fetched again after it", async (t) => {
  const source = fakeSource(t);
  const cacheDir = tempCache(t);
  const fetchHtml = createHttpFetcher({ delayMs: 0, cacheDir });
  const list = () => fetchHtml(`${BASE}/selectmeet.php?nat=AUS`, { list: true });

  await list();
  age(cacheDir, LIST_MAX_AGE_MS - HOUR);
  source.meets.push(502);
  assert.doesNotMatch(await list(), /mref=502/, "a resumed backfill doesn't ask again");
  assert.equal(source.hits["selectmeet.php"], 1);

  age(cacheDir, LIST_MAX_AGE_MS + HOUR);
  assert.match(await list(), /mref=502/);
  assert.equal(source.hits["selectmeet.php"], 2);

  // The fresh copy went back on disk, so the window starts over.
  source.meets.push(503);
  assert.doesNotMatch(await list(), /mref=503/);
  assert.equal(source.hits["selectmeet.php"], 2);
});

test("a page that isn't a list never goes stale", async (t) => {
  const source = fakeSource(t);
  const cacheDir = tempCache(t);
  const fetchHtml = createHttpFetcher({ delayMs: 0, cacheDir, listMaxAgeMs: 0 });
  const url = `${BASE}/showsheet.php?mref=501&eref=1&dref=1`;

  const first = await fetchHtml(url);
  age(cacheDir, 365 * 24 * HOUR);
  assert.equal(await fetchHtml(url), first);
  assert.equal(source.hits["showsheet.php"], 1);
});

test("the importer marks the meet lists and event lists, and nothing else, as lists", async () => {
  const eventSheet = fs.readFileSync(path.join(FIX, "selectsheet.html"), "utf8");
  const diveSheet = fs.readFileSync(path.join(FIX, "showsheet.html"), "utf8");
  const asked = [];
  const fetchHtml = async (url, opts) => {
    const page = new URL(url).pathname.split("/").at(-1);
    asked.push([page, opts?.list === true]);
    if (page === "selectmeet.php") return '<tr><td><a href="selectevent.php?mref=501">Meet</a></td></tr>';
    if (page === "selectevent.php") return '<a href="selectsheet.php?mref=501&amp;eref=1">Event</a>';
    return page === "selectsheet.php" ? eventSheet : diveSheet;
  };

  const [meet] = await discoverMeets(fetchHtml, { countries: AUS });
  const stats = { meets: 0, events: 0, results: 0, dives: 0 };
  await importMeet(noDb, fetchHtml, meet, stats, { dryRun: true });

  const lists = new Set(asked.filter(([, list]) => list).map(([page]) => page));
  const rest = new Set(asked.filter(([, list]) => !list).map(([page]) => page));
  assert.deepEqual([...lists].sort(), ["selectevent.php", "selectmeet.php"]);
  assert.deepEqual([...rest].sort(), ["selectsheet.php", "showsheet.php"]);
});

test("the server's sync asks for the lists every time it runs", async (t) => {
  const source = fakeSource(t);
  const cacheDir = tempCache(t);
  const run = async () => {
    const started = startImport(noDb, { nat: "AUS", limitMeets: 0, cacheDir });
    assert.equal(started.ok, true);
    while (getImportStatus().running) await new Promise((r) => setTimeout(r, 5));
    assert.equal(getImportStatus().error, null);
    return getImportStatus().stats.discovered;
  };

  assert.equal(await run(), 1);
  source.meets.push(502);
  assert.equal(await run(), 2);
});
