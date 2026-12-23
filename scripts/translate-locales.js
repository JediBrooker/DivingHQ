#!/usr/bin/env node
//
// translate-locales.js: AI-assisted i18n translation pipeline.
//
// Reads src/locales/en.json (the source of truth) and spits out
// translated dictionaries for every other supported locale by
// asking an AI provider to translate the leaf strings. Keeps the
// JSON structure and ICU MessageFormat placeholders untouched.
// Also processes translations/{ui,service,articles} after the original
// dictionaries. Run npm run extract:copy to refresh their source lists.
// --diff is limited to the original keyed dictionaries.
//
// Usage:
//   # OpenAI Responses API (default when OPENAI_API_KEY is set)
//   OPENAI_API_KEY=sk-… node scripts/translate-locales.js --provider openai
//
//   # Pick the model your OpenAI account should use for translation
//   OPENAI_API_KEY=sk-… OPENAI_MODEL=gpt-5-mini node scripts/translate-locales.js
//
//   # Anthropic Messages API (legacy/default when only ANTHROPIC_API_KEY is set)
//   ANTHROPIC_API_KEY=sk-… node scripts/translate-locales.js
//
//   # Limit to specific locales
//   OPENAI_API_KEY=sk-… node scripts/translate-locales.js --provider openai --locales es,fr
//
//   # Don't overwrite, write to .new.json side-files instead so you can diff/proofread
//   OPENAI_API_KEY=sk-… node scripts/translate-locales.js --provider openai --diff
//
//   # Dry-run: report what WOULD be translated without making API
//   # calls or writing files. No API key needed.
//   node scripts/translate-locales.js --dry-run --locales fr,de,it
//
// What counts as "needs translation":
//   1. Keys that are entirely absent from a locale file (rare, the
//      seed script copies the en.json structure into every locale).
//   2. Keys whose value EQUALS the English source, i.e. an English
//      placeholder, unless this exact key, wording, and locale have
//      been reviewed as identical in both languages.
//
// Anything else (a hand-translated value that happens not to match
// the English) gets left alone unless --force is passed.
//
// Design notes:
//
// • We send the WHOLE flattened dictionary in ONE prompt per locale.
//   At <2000 keys this fits comfortably in a single model call,
//   keeps surrounding-key context (so e.g. "Submit" near "Save"
//   gets the right verb tense), and costs about $0.02 per locale.
//
// • Placeholders ({minutes}, {n}, etc.) get preserved verbatim, we
//   explicitly tell the model not to translate or reorder them.
//
// • The model's JSON output is parsed strictly; any malformed
//   response aborts that locale so a half-translated file never
//   lands in src/locales/.
//
// • Federations who'd rather hand-translate can just skip this
//   script and edit the per-locale JSON directly. It never nukes
//   their work without --force.

const fs = require("fs");
const path = require("path");

// Load .env from the project root so OPENAI_API_KEY / ANTHROPIC_API_KEY
// (plus TRANSLATE_PROVIDER, OPENAI_MODEL, etc.) reach process.env no
// matter what directory this script gets run from. Soft-required: if
// dotenv isn't installed the script still works fine, env vars set
// directly in the shell still resolve. dotenv's already a runtime dep
// of the server anyway, so the require should always succeed here.
try {
  const result = require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
  // Gotcha: dotenv won't overwrite a var already present in process.env,
  // which is correct for a deliberately-exported value. But an EMPTY
  // pre-existing var (e.g. a shell profile or sandbox that exports
  // `ANTHROPIC_API_KEY=`) would then shadow a real key in .env and
  // script would wrongly report the key as missing.
  // Treat blank existing vars as unset and backfill them from the
  // parsed .env; a non-empty exported value still wins.
  const parsed = (result && result.parsed) || {};
  for (const [k, v] of Object.entries(parsed)) {
    if (v && !String(process.env[k] || "").trim()) process.env[k] = v;
  }
} catch { /* dotenv not installed, fall through, shell env still works fine */ }

const reviewed = require("./reviewed-translations.json");
const LOCALES_DIR = path.join(__dirname, "..", "src", "locales");
const SOURCE_LOCALE = "en";
const TARGET_LANGUAGES = {
  es: "Spanish (Spain — castellano)",
  fr: "French (international)",
  de: "German (standard German, formal Sie)",
  it: "Italian (standard Italian)",
  pt: "Portuguese (European Portuguese — Portugal)",
  pl: "Polish (standard Polish)",
  cs: "Czech (standard Czech, formal vy address)",
  ru: "Russian (standard Russian)",
  uk: "Ukrainian (standard Ukrainian)",
  fi: "Finnish (standard Finnish)",
  sv: "Swedish (rikssvenska)",
  da: "Danish (standard Danish)",
  no: "Norwegian (bokmål)",
  hu: "Hungarian (standard Hungarian)",
  hr: "Croatian (standard Croatian)",
  sr: "Serbian (standard Serbian, Cyrillic script)",
  zh: "Mandarin Chinese (Simplified Chinese, Mainland)",
  ja: "Japanese (standard Japanese, polite -masu form)",
  ko: "Korean (standard Korean, polite -습니다 form)",
  id: "Indonesian (Bahasa Indonesia)",
  ms: "Malay (Bahasa Melayu, Malaysia)",
  tl: "Tagalog (Filipino)",
  ar: "Arabic (Modern Standard Arabic)",
  tr: "Turkish (standard Turkish)",
  el: "Greek (modern Greek)",
};

const args = process.argv.slice(2);
const filterLocales = parseListArg(args, "--locales");
const providerArg = parseValueArg(args, "--provider");
const modelArg = parseValueArg(args, "--model");
const diffMode = args.includes("--diff");
const force = args.includes("--force");
const dryRun = args.includes("--dry-run");

async function main() {
  const provider = resolveProvider(providerArg);
  const model = resolveModel(provider, modelArg);
  const apiKey = provider === "openai"
    ? process.env.OPENAI_API_KEY
    : process.env.ANTHROPIC_API_KEY;
  if (!apiKey && !dryRun) {
    const envName = provider === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
    fail(`${envName} env var is required for --provider ${provider}. Use --dry-run to preview without an API key.`);
  }

  const sourceFile = path.join(LOCALES_DIR, `${SOURCE_LOCALE}.json`);
  if (!fs.existsSync(sourceFile)) {
    fail(`Missing source dictionary: ${sourceFile}`);
  }
  const sourceJson = JSON.parse(fs.readFileSync(sourceFile, "utf8"));
  console.log(`Source: ${SOURCE_LOCALE}.json (${countLeaves(sourceJson)} strings)`);
  console.log(`Provider: ${provider}${model ? ` (${model})` : ""}`);

  const targets = Object.entries(TARGET_LANGUAGES).filter(([code]) =>
    !filterLocales.length || filterLocales.includes(code));
  let failCount = 0;

  for (const [code, languageName] of targets) {
    const outFile = path.join(
      LOCALES_DIR,
      diffMode ? `${code}.new.json` : `${code}.json`,
    );

    if (!diffMode && !force && fs.existsSync(outFile)) {
      // Figure out what actually needs work here. Two categories:
      //   - missing: key entirely absent from the locale file
      //   - english_stuck: value equals the English source (i.e. a
      //     placeholder waiting to be translated). The seed script
      //     fills every untranslated key with its English value so
      //     the JSON structure stays in sync, and this detector picks
      //     those up so re-running the translator on a partly
      //     hand-translated file finishes the job without nuking
      //     the hand-done work.
      const existing = safeParse(outFile);
      const missing = findMissingKeys(sourceJson, existing);
      const englishStuck = findEnglishStuckKeys(sourceJson, existing, code);
      const todo = [...missing, ...englishStuck];
      if (!todo.length) {
        console.log(`✓ ${code}.json — fully translated (${countLeaves(existing)} keys)`);
        continue;
      }
      const note = missing.length && englishStuck.length
        ? `${missing.length} missing + ${englishStuck.length} english-stuck`
        : missing.length
          ? `${missing.length} missing`
          : `${englishStuck.length} english-stuck`;
      if (dryRun) {
        console.log(`  ${code}.json — ${note} (would translate ${todo.length} key(s))`);
        continue;
      }
      console.log(`+ ${code}.json — ${note}, translating just those…`);
      try {
        const translated = await translateSubset(sourceJson, todo, code, languageName, {
          provider,
          apiKey,
          model,
        });
        const merged = deepMerge(existing, translated);
        fs.writeFileSync(outFile, JSON.stringify(merged, null, 2) + "\n");
        console.log(`✓ ${code}.json — merged ${todo.length} key(s)`);
      } catch (e) {
        console.error(`✗ ${code}.json — ${e.message}`);
        if (e.responseLength) console.error(`  response length: ${e.responseLength}, last 100 chars: ${e.lastChars}`);
        failCount++;
      }
      continue;
    }

    if (dryRun) {
      console.log(`  ${code}.json — file missing, would translate full ${countLeaves(sourceJson)} keys`);
      continue;
    }
    console.log(`→ Translating ${code} (${languageName})…`);
    try {
      const translated = await translateWhole(sourceJson, code, languageName, {
        provider,
        apiKey,
        model,
      });
      fs.writeFileSync(outFile, JSON.stringify(translated, null, 2) + "\n");
      console.log(`✓ ${path.basename(outFile)} — wrote ${countLeaves(translated)} strings`);
    } catch (e) {
      console.error(`✗ ${code}.json — ${e.message}`);
      if (e.responseLength) console.error(`  response length: ${e.responseLength}, last 100 chars: ${e.lastChars}`);
      failCount++;
    }
  }

  if (!diffMode && fs.existsSync(path.join(__dirname, '../translations/ui/en.json'))) {
    await require('./translate-copy').translateCopy({
      scopes: ['ui', 'service', 'articles'],
      locales: targets.map(([code]) => code),
      dryRun, provider, model, apiKey,
    });
  }
  const keyName = provider === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
  console.log(dryRun ? `\nDry-run complete. Re-run without --dry-run (and with ${keyName} set) to execute.` : "\nDone.");
  if (diffMode) {
    console.log("Tip: diff the .new.json files against the current dictionaries");
    console.log("     before promoting them with `mv src/locales/{xx,xx}.new.json src/locales/xx.json`.");
  }
  if (failCount) {
    console.error(`\n${failCount} locale(s) failed — re-run to retry.`);
    process.exit(1);
  }
}

async function translateWhole(source, locale, languageName, context) {
  const prompt = [
    `Translate the following JSON dictionary from English into ${languageName}.`,
    ``,
    `Rules:`,
    `1. Preserve the JSON structure EXACTLY — same keys, same nesting.`,
    `2. Translate ONLY the string VALUES, never the keys.`,
    `3. Preserve ALL placeholders verbatim: {n}, {minutes}, {round}, {name}, {event}, {date}, {rounds}, {height}, {total}, etc. Do NOT translate or reorder them.`,
    `4. Preserve emoji and special characters (✓, →, ←, …, ↻, R{round}) verbatim.`,
    `5. Preserve inline HTML tags (<strong>…</strong>, <em>…</em>, <a …>…</a>) verbatim — DO translate the text BETWEEN the tags, but never translate the tag names, attributes, or angle-brackets themselves.`,
    `6. Use the formal/respectful register that fits a sports federation context. In Spanish use second-person plural address (tu/tus) as it reads warmer for an athlete community. In German use the formal Sie form.`,
    `7. Output ONLY the translated JSON object. No prose before or after. No markdown fences.`,
    `8. The output MUST be valid JSON. Never place a literal ASCII double-quote character (") inside a string value — it terminates the JSON string and breaks parsing. For locale-specific quotation marks use ONLY Unicode characters (German „ and \\u201C, French « », etc.). If you absolutely need a double-quote inside a value, escape it as \\".`,
    ``,
    `Source dictionary:`,
    JSON.stringify(source, null, 2),
  ].join("\n");

  const text = await callAiProvider(prompt, context);
  const json = safeJsonParse(text);
  if (!json || typeof json !== "object") {
    const err = new Error(`malformed JSON for ${locale} (${text.length} chars, starts: ${JSON.stringify(text.slice(0, 80))}, ends: ${JSON.stringify(text.slice(-80))})`);
    err.responseLength = text.length;
    err.lastChars = text.slice(-100);
    throw err;
  }
  return json;
}

async function translateWithRetry(subset, locale, languageName, context, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await translateWhole(subset, locale, languageName, context);
    } catch (e) {
      if (attempt < retries) {
        console.log(`  ${locale}: retry ${attempt + 1}/${retries}…`);
        continue;
      }
      throw e;
    }
  }
}

async function translateSubset(source, missingPaths, locale, languageName, context) {
  const BATCH = 50;
  if (missingPaths.length <= BATCH) {
    const subset = {};
    for (const pathArr of missingPaths) {
      setAtPath(subset, pathArr, getAtPath(source, pathArr));
    }
    return translateWithRetry(subset, locale, languageName, context);
  }
  let merged = {};
  let skipped = 0;
  const total = Math.ceil(missingPaths.length / BATCH);
  for (let i = 0; i < missingPaths.length; i += BATCH) {
    const batchNum = Math.floor(i / BATCH) + 1;
    const chunk = missingPaths.slice(i, i + BATCH);
    const subset = {};
    for (const pathArr of chunk) {
      setAtPath(subset, pathArr, getAtPath(source, pathArr));
    }
    try {
      const part = await translateWithRetry(subset, locale, languageName, context);
      merged = deepMerge(merged, part);
      console.log(`  ${locale}: batch ${batchNum}/${total} done`);
    } catch {
      console.log(`  ${locale}: batch ${batchNum}/${total} skipped (will retry next run)`);
      skipped++;
    }
  }
  if (skipped && !Object.keys(merged).length) {
    throw new Error(`all ${total} batches failed for ${locale}`);
  }
  if (skipped) {
    console.log(`  ${locale}: ${total - skipped}/${total} batches OK, ${skipped} deferred`);
  }
  return merged;
}

async function callAiProvider(prompt, context) {
  if (context.provider === "openai") {
    return callOpenAI(prompt, context.apiKey, context.model);
  }
  return callClaude(prompt, context.apiKey, context.model);
}

async function callOpenAI(prompt, apiKey, model) {
  // Uses the OpenAI Responses API via native fetch so we don't need
  // to pull in an SDK dependency just for translation maintenance.
  const baseUrl = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
  // Validate the base URL against an allowlist so a poisoned .env
  // (or stale shell rc) can't redirect the OPENAI_API_KEY off to an
  // attacker-controlled host. Only https: + openai.com (or localhost
  // for tests/proxies) is allowed by default. Got a legit enterprise
  // endpoint? Override via OPENAI_BASE_URL_ALLOW (comma-separated
  // host suffixes).
  validateOpenAIBaseUrl(baseUrl);
  const maxOutputTokens = parsePositiveInt(process.env.TRANSLATE_MAX_TOKENS, 12000);
  const res = await fetch(`${baseUrl}/responses`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      input: [
        {
          role: "user",
          content: [{ type: "input_text", text: prompt }],
        },
      ],
      max_output_tokens: maxOutputTokens,
      text: { format: { type: "json_object" } },
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const exhausted = body?.error?.type === 'insufficient_quota';
    const err = new Error(`OpenAI API ${res.status}` + (exhausted ? ' (insufficient quota)' : ''));
    err.exhausted = exhausted;
    throw err;
  }
  const body = await res.json();
  if (body?.error) {
    throw new Error("OpenAI API error");
  }
  const text = extractOpenAIText(body);
  if (!text) {
    throw new Error("OpenAI API returned no text");
  }
  return text;
}

async function callClaude(prompt, apiKey, model) {
  // Hits the public Anthropic messages API. Model's picked for a
  // balance of cost and quality on short translation tasks.
  //
  // Assistant prefill forces the model to start with "{" so it
  // stays in JSON mode and doesn't bail mid-object with end_turn.
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: parsePositiveInt(process.env.TRANSLATE_MAX_TOKENS, 16384),
      messages: [
        { role: "user", content: prompt },
        { role: "assistant", content: "{" },
      ],
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    fail(`Anthropic API ${res.status}: ${body.slice(0, 500)}`);
  }
  const body = await res.json();
  const text = body?.content?.[0]?.text;
  if (!text) {
    fail(`Anthropic API returned no text:\n${JSON.stringify(body).slice(0, 500)}`);
  }
  return "{" + text;
}

// ---------- Helpers ----------

function resolveProvider(arg) {
  // Explicit --provider flag (or TRANSLATE_PROVIDER env) always wins.
  const requested = (arg || process.env.TRANSLATE_PROVIDER || "").trim().toLowerCase();
  if (requested) {
    if (requested === "openai" || requested === "anthropic") return requested;
    fail(`Unknown translation provider "${requested}". Use --provider openai or --provider anthropic.`);
  }
  // Auto-detect: per the wiki Languages.md "Choosing a provider"
  // table, Anthropic is the default WHEN BOTH KEYS ARE PRESENT
  // (it was the original provider). OpenAI only gets picked when
  // Anthropic's key is absent. This is intentional, so if a box has
  // both keys but you want OpenAI anyway, set
  // `TRANSLATE_PROVIDER=openai` to override.
  if (process.env.OPENAI_API_KEY && !process.env.ANTHROPIC_API_KEY) return "openai";
  return "anthropic";
}

function validateOpenAIBaseUrl(baseUrl) {
  let parsed;
  try { parsed = new URL(baseUrl); }
  catch { fail(`OPENAI_BASE_URL is not a valid URL: ${baseUrl}`); }
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
    fail(`OPENAI_BASE_URL must be https:// (got ${parsed.protocol})`);
  }
  const allowed = [
    "openai.com",
    "azure.com",        // Azure OpenAI deployments
    "localhost",
    "127.0.0.1",
  ];
  const extra = (process.env.OPENAI_BASE_URL_ALLOW || "")
    .split(",").map(s => s.trim()).filter(Boolean);
  const host = parsed.hostname.toLowerCase();
  const isAllowed = [...allowed, ...extra].some(suffix =>
    host === suffix || host.endsWith(`.${suffix}`));
  if (!isAllowed) {
    fail(
      `OPENAI_BASE_URL host '${host}' is not on the allowlist. ` +
      `If this is an intentional enterprise endpoint, set OPENAI_BASE_URL_ALLOW=` +
      `'<host-suffix>' (comma-separated) to include it.`,
    );
  }
}

function resolveModel(provider, arg) {
  if (arg) return arg;
  if (provider === "openai") {
    return process.env.OPENAI_MODEL || process.env.OPENAI_TRANSLATE_MODEL || "gpt-5-mini";
  }
  // Defaults to the latest Sonnet (this was claude-3-5-sonnet-latest
  // until the 4.x line got promoted). Override with the ANTHROPIC_MODEL
  // env var if you need a specific snapshot, e.g. for reproducible
  // re-runs across the same locale set.
  return process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5";
}

function extractOpenAIText(body) {
  if (typeof body?.output_text === "string" && body.output_text.trim()) {
    return body.output_text;
  }
  const chunks = [];
  for (const item of body?.output || []) {
    if (item?.type === "message") {
      for (const part of item.content || []) {
        if (part?.type === "output_text" && typeof part.text === "string") {
          chunks.push(part.text);
        }
      }
    } else if (item?.type === "output_text" && typeof item.text === "string") {
      chunks.push(item.text);
    }
  }
  return chunks.join("\n").trim();
}

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function isSymbolOnly(value) {
  const withoutPlaceholders = value.replace(/\{[^}]+\}/g, "");
  return !/\p{L}|\p{N}/u.test(withoutPlaceholders);
}

function safeJsonParse(text) {
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const { text: repaired, repairs } = repairJsonQuotes(cleaned);
    if (repairs) {
      console.log(`  (repaired ${repairs} unescaped quote(s) in JSON response)`);
      try { return JSON.parse(repaired); } catch { return null; }
    }
    return null;
  }
}

function repairJsonQuotes(text) {
  let result = "";
  let inString = false;
  let repairs = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (!inString) {
      result += ch;
      if (ch === '"') inString = true;
      i++;
    } else if (ch === "\\") {
      result += ch + (text[i + 1] || "");
      i += 2;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      const next = text[j];
      if (next === ":" || next === "," || next === "}" || next === "]" || j >= text.length) {
        result += ch;
        inString = false;
      } else {
        result += '\\"';
        repairs++;
      }
      i++;
    } else {
      result += ch;
      i++;
    }
  }
  return { text: result, repairs };
}

function safeParse(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return {}; }
}

function countLeaves(obj) {
  let n = 0;
  walk(obj, () => { n++; });
  return n;
}

function walk(obj, cb, pathArr = []) {
  for (const [k, v] of Object.entries(obj || {})) {
    if (v && typeof v === "object" && !Array.isArray(v)) walk(v, cb, [...pathArr, k]);
    else cb([...pathArr, k], v);
  }
}

function findMissingKeys(source, target) {
  const missing = [];
  walk(source, (pathArr) => {
    if (getAtPath(target, pathArr) === undefined) missing.push(pathArr);
  });
  return missing;
}

// Detect keys whose value in the target matches the English
// source, i.e. an English placeholder still waiting to be translated.
// Skips keys that don't exist in the target at all since those are
// already caught by findMissingKeys, so don't double-report.
function findEnglishStuckKeys(source, target, locale) {
  const stuck = [];
  walk(source, (pathArr, sourceVal) => {
    const targetVal = getAtPath(target, pathArr);
    if (targetVal === undefined) return;
    if (typeof sourceVal === "string" && isSymbolOnly(sourceVal)) return;
    if (targetVal !== sourceVal) return;
    // A translation can legitimately match English (French "Contact",
    // product names). A new label or a change of wording needs fresh review.
    const locales = reviewed[pathArr.join(".")]?.[sourceVal];
    if (Array.isArray(locales) && locales.includes(locale)) return;
    stuck.push(pathArr);
  });
  return stuck;
}

function getAtPath(obj, pathArr) {
  let cur = obj;
  for (const seg of pathArr) {
    if (cur == null) return undefined;
    cur = cur[seg];
  }
  return cur;
}

function setAtPath(obj, pathArr, value) {
  let cur = obj;
  for (let i = 0; i < pathArr.length - 1; i++) {
    if (cur[pathArr[i]] == null) cur[pathArr[i]] = {};
    cur = cur[pathArr[i]];
  }
  cur[pathArr[pathArr.length - 1]] = value;
}

function deepMerge(base, overlay) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(overlay)) {
    if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object") {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function parseListArg(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || !args[idx + 1]) return [];
  return args[idx + 1].split(",").map(s => s.trim()).filter(Boolean);
}

function parseValueArg(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || !args[idx + 1]) return null;
  return args[idx + 1];
}

function fail(msg) {
  console.error("✗", msg);
  process.exit(1);
}

if (require.main === module) main().catch((err) => fail(err.message || String(err)));
module.exports = { TARGET_LANGUAGES, callAiProvider, resolveModel };
