#!/usr/bin/env python3
"""Merge a Dependabot security fix once its tests have passed.

Run by .github/workflows/dependabot-merge.yml in three ways:

  * after the test workflow finishes on a Dependabot pull request;
  * once a day, over every open Dependabot pull request, to pick up the ones
    that were too new, were behind main, or were missed;
  * by hand with a pull request number, as a dry run that never merges.

It merges only when every one of these holds:

  * the pull request was opened by Dependabot itself, from a branch of this
    repository, into the default branch, and is open and not a draft;
  * it holds exactly one commit, written by Dependabot, made and signed by
    GitHub, and (after a test run) that is the commit the tests ran on;
  * it changes nothing but package.json and lock files;
  * every library in it moves by a patch or minor version. A major jump (or a
    0.x minor one, a downgrade, or a version this can't read) is left for a
    person, because those are the ones that break things;
  * every new version has been public for MIN_AGE_DAYS days. A hijacked
    release of a library is usually pulled within hours or days, and a person
    merging by hand would rarely have been that fast;
  * GitHub reports the pull request as ready to merge (required checks passed,
    up to date where the branch rules ask for it).

GitHub's own rules for the branch still apply to the merge on top of all that.

After merging it starts the test/publish workflow on the default branch, because
a merge made by a workflow does not start one by itself.

Anything it will not merge it leaves exactly as it was and says why in the run
summary. It never closes, edits or comments on a pull request.
"""
import datetime
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request

DEPENDABOT_LOGIN = "dependabot[bot]"
DEPENDABOT_ID = 49699333
GITHUB_WEB_LOGIN = "web-flow"  # the account GitHub commits as, for commits made through it
GITHUB_WEB_ID = 19864447
PACKAGE_FILES = {"package.json", "package-lock.json", "npm-shrinkwrap.json"}

_UPDATES = re.compile(r"^Updates `([^`]+)` from (\S+) to (\S+?)\.?\s*$", re.M)
_BUMPS = re.compile(r"^Bumps \[([^\]]+)\]\([^)]*\) from (\S+) to (\S+?)\.?\s*$", re.M)
_DECLARED = re.compile(r"^- dependency-name: \"?([^\"\n]+?)\"?\s*$", re.M)
_VERSION = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)$")


# ---- what the commit message says -------------------------------------------

def changes(message):
    """(library, old version, new version) for each update the message states, in order."""
    found = _UPDATES.findall(message) or _BUMPS.findall(message)
    seen, out = set(), []
    for item in found:
        if item not in seen:
            seen.add(item)
            out.append(item)
    return out


def declared(message):
    """Library names in Dependabot's metadata block at the foot of the message."""
    start = message.find("\nupdated-dependencies:")
    if start == -1:
        return []
    end = message.find("\n...", start)
    return _DECLARED.findall(message[start : end if end != -1 else len(message)])


def jump(old, new):
    """'patch', 'minor', 'major' or 'unknown' for a move from old to new."""
    a, b = _VERSION.match(old), _VERSION.match(new)
    if not a or not b:
        return "unknown"
    a, b = tuple(map(int, a.groups())), tuple(map(int, b.groups()))
    if b <= a:
        return "unknown"
    if a[0] != b[0]:
        return "major"
    if a[0] == 0 and (a[1] != b[1] or a[1] == 0):
        # Below 1.0 the second number is the breaking one, and below 0.1 every
        # release may be.
        return "major"
    if a[1] != b[1]:
        return "minor"
    return "patch"


def decide(message):
    """(merge?, reason) from the Dependabot commit message alone."""
    names = declared(message)
    if not names:
        return False, "could not read Dependabot's metadata block in the commit message"
    found = changes(message)
    if not found:
        return False, "could not read which versions change"
    missing = [n for n in names if n not in {c[0] for c in found}]
    if missing:
        return False, "no versions stated for: " + ", ".join(missing)
    sized = [(f"{name} {old} to {new}", jump(old, new)) for name, old, new in found]
    held = [f"{text} ({size})" for text, size in sized if size not in ("patch", "minor")]
    if held:
        return False, "too big a jump to merge unattended: " + "; ".join(held)
    return True, "; ".join(f"{text} ({size})" for text, size in sized)


# ---- what GitHub says about the pull request --------------------------------

def guard(pr, commits, repo, default_branch, tested_sha, need_tested=True):
    """None when the pull request is one this may merge, else the reason it is not."""
    user = pr.get("user") or {}
    if user.get("login") != DEPENDABOT_LOGIN or user.get("id") != DEPENDABOT_ID:
        return "not opened by Dependabot"
    if pr.get("state") != "open":
        return "not open"
    if pr.get("draft"):
        return "a draft"
    head, base = pr.get("head") or {}, pr.get("base") or {}
    if ((head.get("repo") or {}).get("full_name")) != repo:
        return "from another repository"
    if base.get("ref") != default_branch:
        return f"targets {base.get('ref')}, not {default_branch}"
    if need_tested and not tested_sha:
        return "no record of which commit the tests ran on"
    if tested_sha and head.get("sha") != tested_sha:
        return "has a newer commit than the one the tests ran on"
    if not commits:
        return "has no commits"
    if len(commits) != 1:
        return "has more than one commit"
    commit = commits[0]
    if commit.get("sha") != head.get("sha"):
        return "its commit does not match the head of the branch"
    author = commit.get("author") or {}
    if author.get("login") != DEPENDABOT_LOGIN or author.get("id") != DEPENDABOT_ID:
        return "holds a commit not written by Dependabot"
    committer = commit.get("committer") or {}
    if committer.get("login") != GITHUB_WEB_LOGIN or committer.get("id") != GITHUB_WEB_ID:
        return "holds a commit not made by GitHub"
    if not ((commit.get("commit") or {}).get("verification") or {}).get("verified"):
        return "holds a commit that is not signed"
    return None


def files_ok(filenames):
    """None when only package and lock files change, else the reason."""
    if not filenames:
        return "changes no files"
    other = [f for f in filenames if f.rsplit("/", 1)[-1] not in PACKAGE_FILES]
    if other:
        return "changes files other than package and lock files: " + ", ".join(other[:5])
    return None


def ecosystem(branch):
    """'npm_and_yarn' for dependabot/npm_and_yarn/..., '' when it is not a Dependabot branch."""
    parts = (branch or "").split("/")
    return parts[1] if len(parts) >= 3 and parts[0] == "dependabot" else ""


# ---- how long the new versions have been public -----------------------------

def _when(text):
    try:
        return datetime.datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None


def old_enough(published, now, days):
    """True when `published` is at least `days` whole days before `now` (ISO times)."""
    then, at = _when(published), _when(now)
    if then is None or at is None or then.tzinfo is None or at.tzinfo is None:
        return False
    return datetime.timedelta(days=days) <= at - then


def too_new(found, lookup, now, days):
    """None when every new version is `days` old, else the reason.

    lookup(name) returns {version: ISO publish time} for a library.
    """
    if days <= 0:
        return None
    young = []
    for name, _old, new in found:
        try:
            published = (lookup(name) or {}).get(new)
        except Exception:  # the registry not answering must hold, not crash
            published = None
        then, at = _when(published), _when(now)
        if then is None or at is None:
            return f"could not find when {name} {new} was published"
        if not old_enough(published, now, days):
            age = max((at - then).days, 0)
            young.append(f"{name} {new} ({age} day{'' if age == 1 else 's'} old)")
    if young:
        return f"released less than {days} days ago: " + "; ".join(young)
    return None


def npm_times(name):
    url = "https://registry.npmjs.org/" + urllib.parse.quote(name, safe="@")
    with urllib.request.urlopen(url, timeout=30) as reply:
        return json.load(reply).get("time") or {}


# ---- which way it was started -----------------------------------------------

def mode(event, _pr_input):
    """'tested' after a test run, 'sweep' for the daily check, 'dry' for anything else."""
    return {"workflow_run": "tested", "schedule": "sweep"}.get(event, "dry")


def clean(text):
    """Text from a pull request, safe to print in a workflow command and a code span."""
    text = re.sub(r"%[0-9A-Fa-f]{2}", " ", str(text))
    text = re.sub(r"[\r\n`]", " ", text).replace("::", ": :")
    return re.sub(r"\s+", " ", text).strip()[:120]


# ---- talking to GitHub ------------------------------------------------------

def gh(*args, check=True):
    done = subprocess.run(["gh", *args], capture_output=True, text=True)
    if check and done.returncode != 0:
        raise RuntimeError(f"gh {' '.join(args[:3])} failed: {done.stderr.strip()[:400]}")
    return done


def say(text, level="notice"):
    print(f"::{level}::{text}")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write(text + "\n\n")


def ready(repo, number):
    """GitHub's own verdict on the pull request: CLEAN means it can be merged now."""
    state = "UNKNOWN"
    for _ in range(6):
        state = gh("pr", "view", str(number), "--repo", repo, "--json", "mergeStateStatus",
                   "-q", ".mergeStateStatus").stdout.strip()
        if state != "UNKNOWN":
            break
        time.sleep(5)
    return state


def consider(pr, how, repo, default_branch, tested_sha, min_days, now):
    """Look at one pull request and merge it if everything holds. True when merged."""
    number = int(pr["number"])
    label = f"#{number} `{clean(pr.get('title', ''))}`"
    dry = how == "dry"
    commits = json.loads(gh("api", f"repos/{repo}/pulls/{number}/commits").stdout)

    # A dry run usually names a pull request that is already merged, so "is it
    # open" and "which commit was tested" are not asked of it.
    looked_at = dict(pr, state="open") if dry else pr
    refused = guard(looked_at, commits, repo, default_branch,
                    "" if how != "tested" else tested_sha, need_tested=how == "tested")
    if refused:
        say(f"Left alone: {label}. Reason: {refused}.")
        return False

    files = json.loads(gh("api", f"repos/{repo}/pulls/{number}/files?per_page=100").stdout)
    refused = files_ok([f.get("filename", "") for f in files]) if len(files) < 100 else "changes 100 files or more"
    if refused:
        say(f"Left for you: {label}. It {refused}.")
        return False

    message = commits[0]["commit"]["message"]
    ok, why = decide(message)
    if not ok:
        say(f"Left for you: {label}. {why[0].upper() + why[1:]}.")
        return False

    kind = ecosystem(pr["head"]["ref"])
    if kind != "npm_and_yarn":
        say(f"Left for you: {label}. This can only check the age of npm releases, and this is {kind or 'not a Dependabot branch'}.")
        return False
    young = too_new(changes(message), npm_times, now, min_days)
    if young:
        say(f"Waiting: {label}. {young[0].upper() + young[1:]}. The daily check will look again.")
        return False

    if dry:
        say(f"Dry run: would merge {label} if GitHub reports it ready. {why}.")
        return False

    state = ready(repo, number)
    if state != "CLEAN":
        say(f"Not merged yet: {label}. GitHub reports it as {state.lower()} "
            "(checks not all passed, or behind main and waiting for Dependabot to rebase it).")
        return False

    merged = gh("pr", "merge", str(number), "--repo", repo, "--merge",
                "--match-head-commit", pr["head"]["sha"], check=False)
    if merged.returncode != 0:
        say(f"Not merged yet: {label}. GitHub said: {clean(merged.stderr)}")
        return False
    say(f"Merged {label}. {why}.")
    return True


def main():
    repo = os.environ["REPO"]
    default_branch = os.environ["DEFAULT_BRANCH"]
    branch = os.environ.get("HEAD_BRANCH", "")
    tested_sha = os.environ.get("HEAD_SHA", "")
    then_run = os.environ.get("THEN_RUN", "")
    min_days = int(os.environ.get("MIN_AGE_DAYS", "3"))
    pr_input = os.environ.get("DRY_RUN_PR", "").strip()
    how = mode(os.environ.get("EVENT_NAME", ""), pr_input)
    now = datetime.datetime.now(datetime.timezone.utc).isoformat()

    if how == "dry":
        if not pr_input.isdigit():
            say("Dry run needs a pull request number. Nothing done.")
            return 0
        candidates = [json.loads(gh("api", f"repos/{repo}/pulls/{int(pr_input)}").stdout)]
    elif how == "tested":
        if not branch or not tested_sha:
            say("The test run named no branch or commit. Nothing done.")
            return 0
        owner = repo.split("/")[0]
        candidates = json.loads(gh("api", "--method", "GET", f"repos/{repo}/pulls",
                                   "-f", "state=open", "-f", f"head={owner}:{branch}").stdout)
        candidates = [p for p in candidates if (p.get("head") or {}).get("ref") == branch]
        if len(candidates) != 1:
            say("No single open pull request for the branch the tests ran on. Nothing done.")
            return 0
    else:
        candidates = json.loads(gh("api", "--method", "GET", f"repos/{repo}/pulls",
                                   "-f", "state=open", "-f", "per_page=100").stdout)
        candidates = [p for p in candidates if (p.get("user") or {}).get("login") == DEPENDABOT_LOGIN]
        if not candidates:
            print("No open Dependabot pull requests.")
            return 0

    merged = 0
    for pr in candidates:
        try:
            merged += bool(consider(pr, how, repo, default_branch, tested_sha, min_days, now))
        except RuntimeError as problem:
            say(f"Could not finish looking at #{pr.get('number')}: {clean(problem)}", "warning")

    if merged and then_run:
        started = gh("workflow", "run", then_run, "--repo", repo, "--ref", default_branch, check=False)
        if started.returncode != 0:
            say(f"Merged, but could not start {then_run} on {default_branch}: {clean(started.stderr)}", "error")
            return 1
        say(f"Started {then_run} on {default_branch}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
