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

test("the translation CLI fills new source strings even when the keyed dictionary is complete", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dhq-translation-cli-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, "scripts");
  const locales = path.join(root, "src", "locales");
  const ui = path.join(root, "translations", "ui");
  for (const dir of [scripts, locales, ui]) fs.mkdirSync(dir, { recursive: true });
  for (const file of ["translate-locales.js", "translate-copy.js", "reviewed-translations.json"]) {
    fs.copyFileSync(path.join(__dirname, "..", "scripts", file), path.join(scripts, file));
  }
  fs.writeFileSync(path.join(locales, "en.json"), JSON.stringify({ save: "Save" }));
  fs.writeFileSync(path.join(locales, "fr.json"), JSON.stringify({ save: "Enregistrer" }));
  fs.writeFileSync(path.join(ui, "en.json"), JSON.stringify(["Next dive {0}"]));
  const fixture = path.join(root, "fixture.cjs");
  fs.writeFileSync(fixture, `
    global.fetch = async (_, options) => {
      const prompt = JSON.parse(options.body).input[0].content[0].text;
      if (!prompt.includes("French") || !prompt.includes("Next dive {0}")) throw new Error("Unexpected input");
      return Response.json({ output_text: JSON.stringify({ "0": "Prochain saut {0}" }) });
    };
  `);
  execFileSync(process.execPath, ["--require", fixture, path.join(scripts, "translate-locales.js"),
    "--provider", "openai", "--locales", "fr"], {
    cwd: root, env: { OPENAI_API_KEY: "test-only" }, timeout: 5000, stdio: "pipe",
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ui, "fr.json"), "utf8")),
    { "Next dive {0}": "Prochain saut {0}" });
});
