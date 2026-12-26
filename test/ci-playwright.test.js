const { test } = require("node:test");
const assert = require("node:assert/strict");
const { verifiedPlaywrightRun } = require("../scripts/ci-playwright");

const tree = "a".repeat(40);
const push = { ref: "refs/heads/main", before: "base", after: "merge", forced: false };

function fixture() {
  const pr = {
    number: 42, merged_at: "2026-12-26T01:00:00Z", merge_commit_sha: "merge",
    base: { ref: "main", sha: "base" }, head: { sha: "head" },
  };
  const run = {
    id: 123, event: "pull_request", head_sha: "head", conclusion: "success",
    // GitHub can return an empty list once the branch has been deleted.
    pull_requests: [],
  };
  const step = { name: `Run e2e (full browser matrix) [refs/pull/42/merge ${tree}]`, conclusion: "success" };
  const job = { name: "Playwright e2e", conclusion: "success", steps: [step] };
  const responses = {
    "commits/merge/pulls": [pr],
    "actions/workflows/ci.yml/runs?event=pull_request&head_sha=head&per_page=1": { workflow_runs: [run] },
    "actions/runs/123/jobs": { jobs: [job] },
  };
  return { pr, run, job, step, api: (path) => responses[path] };
}

test("a merged PR can reuse its successful full Playwright run for the identical tree", () => {
  assert.equal(verifiedPlaywrightRun(push, tree, fixture().api), 123);
});

test("direct pushes, including translations, have no matching PR", () => {
  assert.equal(verifiedPlaywrightRun(push, tree, () => []), null);
});

test("a different tree, base, ref, or forced update always runs Playwright", () => {
  const { api } = fixture();
  assert.equal(verifiedPlaywrightRun(push, "", api), null);
  assert.equal(verifiedPlaywrightRun(push, "b".repeat(40), api), null);
  for (const change of [{ before: "other" }, { ref: "refs/heads/topic" }, { forced: true }]) {
    assert.equal(verifiedPlaywrightRun({ ...push, ...change }, tree, api), null);
  }
});

test("a merge without a PR workflow run still runs Playwright", () => {
  const { api } = fixture();
  assert.equal(verifiedPlaywrightRun(push, tree, (path) =>
    path.startsWith("actions/") ? { workflow_runs: [] } : api(path)
  ), null);
});

test("unrelated, incomplete, skipped, or failed PR checks cannot suppress Playwright", () => {
  for (const change of [
    { pr: { merged_at: null } },
    { pr: { merge_commit_sha: "another" } },
    { pr: { number: 43 } },
    { run: { event: "workflow_dispatch" } },
    { run: { head_sha: "older" } },
    { run: { conclusion: null } },
    { run: { conclusion: "cancelled" } },
    { job: { conclusion: "skipped" } },
    { job: { steps: [] } },
    { step: { name: "Run e2e (chromium only)" } },
    { step: { conclusion: "failure" } },
  ]) {
    const f = fixture();
    for (const [key, value] of Object.entries(change)) Object.assign(f[key], value);
    assert.equal(verifiedPlaywrightRun(push, tree, f.api), null, JSON.stringify(change));
  }
});
