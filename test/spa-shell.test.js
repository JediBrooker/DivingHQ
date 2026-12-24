// The SEO plumbing that doesn't need a server: the shell rewrite that gives
// every deep link its own canonical URL (lib/spa-shell.js), and the sitemap
// staying in step with the guide. The HTTP side (robots.txt and sitemap.xml
// answered as files, not the SPA shell) is in test/integration.test.js.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { renderShell, renderCrawlerFile, publicOrigin, HOSTED_ORIGIN } = require("../lib/spa-shell");

const ROOT = path.join(__dirname, "..");
// The source shell. Vite leaves the head tags alone, so this is what
// dist/index.html carries too.
const SHELL = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

const canonical = (html) => html.match(/<link rel="canonical" href="([^"]*)">/)?.[1];
const ogUrl = (html) => html.match(/<meta property="og:url" content="([^"]*)">/)?.[1];

test("the shell has the tags renderShell rewrites, and no stale notes", () => {
  assert.equal(canonical(SHELL), "https://divinghq.app/");
  assert.equal(ogUrl(SHELL), "https://divinghq.app/");
  for (const tag of ['name="description"', 'property="og:title"', 'property="og:image"', 'name="twitter:card"']) {
    assert.ok(SHELL.includes(tag), `index.html is missing ${tag}`);
  }
  assert.match(SHELL, /<meta name="twitter:card" content="summary_large_image">/);
  assert.ok(fs.existsSync(path.join(ROOT, "public", "og-image.png")), "og:image points at a file that exists");
  assert.doesNotMatch(SHELL, /public\/index\.html/, "the old developer note is gone");
});

test("each deep link gets its own canonical URL and og:url", () => {
  const out = renderShell(SHELL, { origin: HOSTED_ORIGIN, path: "/guide/faq" });
  assert.equal(canonical(out), "https://divinghq.app/guide/faq");
  assert.equal(ogUrl(out), "https://divinghq.app/guide/faq");
  // Nothing else in the page moves.
  assert.equal(out.replace(/guide\/faq/g, ""), SHELL);
});

test("the game prototype stays out of search results and the sitemap", () => {
  for (const path of ["/game", "/game/"]) {
    assert.match(renderShell(SHELL, { path }), /<meta name="robots" content="noindex">/);
  }
  assert.doesNotMatch(renderShell(SHELL, { path: "/" }), /noindex/);
  const sitemap = fs.readFileSync(path.join(ROOT, "public", "sitemap.xml"), "utf8");
  assert.doesNotMatch(sitemap, /\/(?:game|play)\/?<\/loc>/);
});

test("a self-hosted origin replaces the hosted one everywhere", () => {
  const out = renderShell(SHELL, { origin: "https://diving.example.org", path: "/privacy" });
  assert.equal(canonical(out), "https://diving.example.org/privacy");
  assert.match(out, /<meta property="og:image" content="https:\/\/diving\.example\.org\/og-image\.png">/);
  assert.ok(!out.includes(HOSTED_ORIGIN), "no divinghq.app URLs left behind");
});

test("the requested path can't break out of the attribute", () => {
  const out = renderShell(SHELL, { path: '/x"><script>alert(1)</script>' });
  assert.equal(canonical(out), "https://divinghq.app/x&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
  assert.ok(!out.includes("<script>alert(1)"));
  // A "$&" in the path is text, not a replacement pattern.
  assert.equal(canonical(renderShell(SHELL, { path: "/a$&b" })), "https://divinghq.app/a$&amp;b");
  assert.equal(canonical(renderShell(SHELL, { path: "no-slash" })), "https://divinghq.app/");
});

test("publicOrigin reads APP_BASE_URL and ignores junk", () => {
  assert.equal(publicOrigin({ APP_BASE_URL: "https://divinghq.app/some/path" }), "https://divinghq.app");
  assert.equal(publicOrigin({ APP_BASE_URL: "http://127.0.0.1:3097" }), "http://127.0.0.1:3097");
  assert.equal(publicOrigin({}), HOSTED_ORIGIN);
  assert.equal(publicOrigin({ APP_BASE_URL: "not a url" }), HOSTED_ORIGIN);
  assert.equal(publicOrigin({ APP_BASE_URL: "javascript:alert(1)" }), HOSTED_ORIGIN);
});

test("robots.txt keeps crawlers off the API and points at the sitemap", () => {
  const robots = fs.readFileSync(path.join(ROOT, "public", "robots.txt"), "utf8");
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Disallow: \/api\/$/m);
  assert.match(robots, /^Sitemap: https:\/\/divinghq\.app\/sitemap\.xml$/m);
});

test("the sitemap lists the public pages and every guide topic", () => {
  const xml = fs.readFileSync(path.join(ROOT, "public", "sitemap.xml"), "utf8");
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  for (const loc of locs) assert.ok(loc.startsWith("https://divinghq.app/"), loc);
  assert.equal(new Set(locs).size, locs.length, "no duplicates");
  const paths = new Set(locs.map((l) => l.slice("https://divinghq.app".length)));
  for (const p of ["/", "/guide", "/login", "/register", "/register-org", "/privacy", "/terms", "/records", "/scoreboard", "/judges"]) {
    assert.ok(paths.has(p), `sitemap is missing ${p}`);
  }
  // Every topic the guide ships, by its slug in topics.js. Adding a topic
  // without listing it here fails this test.
  const topics = fs.readFileSync(path.join(ROOT, "src", "guide", "topics.js"), "utf8");
  const slugs = [...topics.matchAll(/slug: '([^']+)'/g)].map((m) => m[1]);
  assert.ok(slugs.length >= 10, "found the guide topics");
  for (const slug of slugs) assert.ok(paths.has(`/guide/${slug}`), `sitemap is missing /guide/${slug}`);
});

// A self-hosted copy serves the same public/ files, and they'd send crawlers
// to divinghq.app's sitemap and pages unless the origin is swapped too.
test("robots.txt and sitemap.xml follow a self-hosted origin", () => {
  const robots = fs.readFileSync(path.join(ROOT, "public", "robots.txt"), "utf8");
  const xml = fs.readFileSync(path.join(ROOT, "public", "sitemap.xml"), "utf8");
  // The hosted site gets the files exactly as written.
  assert.equal(renderCrawlerFile(robots, { origin: HOSTED_ORIGIN }), robots);
  assert.equal(renderCrawlerFile(xml, { origin: HOSTED_ORIGIN, xml: true }), xml);
  assert.equal(renderCrawlerFile(robots), robots, "no origin means the hosted one");

  const origin = "https://diving.example.org";
  const r = renderCrawlerFile(robots, { origin });
  assert.match(r, /^Sitemap: https:\/\/diving\.example\.org\/sitemap\.xml$/m);
  assert.match(r, /^Disallow: \/api\/$/m, "the rules themselves don't move");
  const x = renderCrawlerFile(xml, { origin, xml: true });
  const locs = [...x.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.equal(locs.length, [...xml.matchAll(/<loc>/g)].length);
  for (const loc of locs) assert.ok(loc.startsWith(`${origin}/`), loc);
  assert.ok(!x.includes(HOSTED_ORIGIN) && !r.includes(HOSTED_ORIGIN), "no divinghq.app URLs left behind");
  // A port survives, and so does the path after it.
  assert.match(renderCrawlerFile(xml, { origin: "http://127.0.0.1:3097", xml: true }), /<loc>http:\/\/127\.0\.0\.1:3097\/guide\/faq<\/loc>/);
});

test("an origin with XML-special characters can't break the sitemap", () => {
  const xml = fs.readFileSync(path.join(ROOT, "public", "sitemap.xml"), "utf8");
  // new URL() keeps "&" in a hostname, so publicOrigin can hand one over.
  const origin = publicOrigin({ APP_BASE_URL: "https://a&b.example" });
  assert.equal(origin, "https://a&b.example");
  const x = renderCrawlerFile(xml, { origin, xml: true });
  assert.match(x, /<loc>https:\/\/a&amp;b\.example\/<\/loc>/);
  assert.doesNotMatch(x, /&(?!amp;)/, "every ampersand is escaped");
});

// /guide/payments and /guide/classes render "Topic not found" while their
// flags are off, so the served sitemap leaves them out until they're on.
test("the sitemap drops guide topics whose feature flag is off", () => {
  const { gatedGuideTopics, dropGatedGuidePages } = require("../lib/spa-shell");
  const topics = fs.readFileSync(path.join(ROOT, "src", "guide", "topics.js"), "utf8");
  const gated = gatedGuideTopics(topics);
  assert.deepEqual(gated.map((g) => g.slug).sort(), ["classes", "payments"]);
  const xml = fs.readFileSync(path.join(ROOT, "public", "sitemap.xml"), "utf8");
  const off = dropGatedGuidePages(xml, gated, () => false);
  assert.ok(!off.includes("/guide/payments") && !off.includes("/guide/classes"));
  assert.ok(off.includes("/guide/quick-start") && off.includes("/guide/faq"), "everything else stays");
  assert.match(off, /<\/urlset>\s*$/);
  const on = dropGatedGuidePages(xml, gated, (k) => k === "payments");
  assert.ok(on.includes("/guide/payments") && !on.includes("/guide/classes"));
});

// The install splash and the pre-paint window chrome come from the
// manifest, the tab from index.html. They drifted: the manifest kept the
// retired cyan-on-near-black palette while the app went Marine blue on a
// light background.
test("the web manifest's colours match the shell's brand and light background", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "public", "manifest.webmanifest"), "utf8"));
  const themeMeta = SHELL.match(/<meta name="theme-color" content="([^"]+)">/)?.[1];
  assert.equal(manifest.theme_color.toLowerCase(), themeMeta.toLowerCase());
  const css = fs.readFileSync(path.join(ROOT, "src", "styles", "app.css"), "utf8");
  // --bg is var(--slate-100) in the default (light) theme.
  const slate100 = css.match(/--slate-100:\s*(#[0-9a-f]{6})/i)[1];
  assert.match(css, /--bg:\s+var\(--slate-100\)/);
  assert.equal(manifest.background_color.toLowerCase(), slate100.toLowerCase());
});
