// A pull_request run checks out GitHub's temporary merge commit. Its SHA
// differs from the final merge, so compare the actual trees recorded by CI.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

function verifiedPlaywrightRun(push, tree, api) {
  if (!/^[a-f0-9]{40}$/.test(tree) || push.ref !== "refs/heads/main" ||
      push.forced !== false || !push.before || !push.after) return null;
  const pr = api(`commits/${push.after}/pulls`).find((p) =>
    p.merged_at && p.merge_commit_sha === push.after &&
    p.base.ref === "main" && p.base.sha === push.before
  );
  if (!pr) return null;

  // Check the latest PR run for this head, never a previous green attempt.
  const [run] = api(`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${pr.head.sha}&per_page=1`).workflow_runs;
  if (run?.event !== "pull_request" || run.head_sha !== pr.head.sha || run.conclusion !== "success") return null;

  // A successful workflow can contain a skipped job. Require the full step
  // from this PR and checkout to have passed in the latest attempt.
  const step = `Run e2e (full browser matrix) [refs/pull/${pr.number}/merge ${tree}]`;
  const { jobs } = api(`actions/runs/${run.id}/jobs`);
  const passed = jobs.some((job) =>
    job.name === "Playwright e2e" && job.conclusion === "success" &&
    job.steps.some((s) => s.name === step && s.conclusion === "success")
  );
  return passed ? run.id : null;
}

function api(path) {
  const url = `repos/${process.env.GITHUB_REPOSITORY}/${path}`;
  return JSON.parse(execFileSync("gh", ["api", url], { encoding: "utf8", timeout: 10000 }));
}

if (require.main === module) {
  const push = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const run = verifiedPlaywrightRun(push, process.env.BUILD_TREE, api);
  if (run) {
    const url = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${run}`;
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Playwright passed on the identical tree in [PR CI](${url}).\n`);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, "verified=true\n");
  } else {
    console.log("No matching PR test result. Running all Playwright projects.");
  }
}

module.exports = { verifiedPlaywrightRun };
