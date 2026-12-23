// Exercise the same dry run as the deploy hook against tiny local dictionaries.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

test("translation review only applies to the exact locale, key, and wording", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dhq-translation-review-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "src", "locales");
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, "scripts"));
  const source = path.join(__dirname, "..", "scripts");
  for (const file of ["translate-locales.js", "reviewed-translations.json"]) {
    fs.copyFileSync(path.join(source, file), path.join(root, "scripts", file));
  }
  const write = (locale, data) => fs.writeFileSync(path.join(dir, locale + ".json"), JSON.stringify(data));
  const preview = () => execFileSync(process.execPath, [path.join(root, "scripts", "translate-locales.js"), "--dry-run", "--locales", "fr,es"], { encoding: "utf8", env: {} });
  const same = { legal: { contact: "Contact" } };
  write("en", same);
  write("fr", same);
  write("es", same);
  const result = preview();
  assert.match(result, /fr\.json — fully translated/);
  assert.match(result, /es\.json — 1 english-stuck/);

  write("en", { legal: { contact: "Contact us" }, newLabel: "Contact" });
  write("fr", { legal: { contact: "Contact us" }, newLabel: "Contact" });
  assert.match(preview(), /fr\.json — 2 english-stuck/);

  write("en", same);
  write("fr", {});
  assert.match(preview(), /fr\.json — 1 missing/);
});
