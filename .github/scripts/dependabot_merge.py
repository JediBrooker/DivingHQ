#!/usr/bin/env python3
"""Merge a Dependabot security fix once its tests have passed.

Run by .github/workflows/dependabot-merge.yml after the test workflow finishes
on a Dependabot pull request. It merges only when every one of these holds:

  * the pull request was opened by Dependabot itself, from a branch of this
    repository, into the default branch, and is open and not a draft;
  * it holds exactly one commit, written and signed by Dependabot, and that is
    the commit the tests ran on;
  * every library in it moves by a patch or minor version. A major jump (or a
    0.x minor one, a downgrade, or a version this can't read) is left for a
    person, because those are the ones that break things.

GitHub's own rules for the branch still apply on top: the merge is refused if a
required check has not passed or the branch is out of date.

After merging it starts the test/publish workflow on the default branch, because
a merge made by a workflow does not start one by itself.

Anything it will not merge it leaves exactly as it was and says why in the run
summary. It never closes, edits or comments on a pull request.
"""
import json
import os
import re
import subprocess
import sys

DEPENDABOT_LOGIN = "dependabot[bot]"
DEPENDABOT_ID = 49699333

_UPDATES = re.compile(r"^Updates `([^`]+)` from (\S+) to (\S+?)\.?\s*$", re.M)
_BUMPS = re.compile(r"^Bumps \[([^\]]+)\]\([^)]*\) from (\S+) to (\S+?)\.?\s*$", re.M)
_DECLARED = re.compile(r"^- dependency-name: \"?([^\"\n]+?)\"?\s*$", re.M)
_VERSION = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)$")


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
    if a[1] != b[1]:
        return "major" if a[0] == 0 else "minor"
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


def guard(pr, commits, repo, default_branch, tested_sha):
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
    if tested_sha and head.get("sha") != tested_sha:
        return "has a newer commit than the one the tests ran on"
    if not commits:
        return "has no commits"
    if len(commits) != 1:
        return "has more than one commit"
    commit = commits[0]
    author = commit.get("author") or {}
    if author.get("login") != DEPENDABOT_LOGIN or author.get("id") != DEPENDABOT_ID:
        return "holds a commit not written by Dependabot"
    if not ((commit.get("commit") or {}).get("verification") or {}).get("verified"):
        return "holds a commit that is not signed"
    return None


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


def find_pull_request(repo, branch, number):
    if number:
        return json.loads(gh("api", f"repos/{repo}/pulls/{int(number)}").stdout)
    owner = repo.split("/")[0]
    found = json.loads(
        gh("api", "--method", "GET", f"repos/{repo}/pulls", "-f", "state=open", "-f", f"head={owner}:{branch}").stdout
    )
    return found[0] if len(found) == 1 else None


def main():
    repo = os.environ["REPO"]
    default_branch = os.environ["DEFAULT_BRANCH"]
    branch = os.environ.get("HEAD_BRANCH", "")
    tested_sha = os.environ.get("HEAD_SHA", "")
    then_run = os.environ.get("THEN_RUN", "")
    dry_number = os.environ.get("DRY_RUN_PR", "").strip()
    dry = bool(dry_number)

    pr = find_pull_request(repo, branch, dry_number)
    if pr is None:
        say(f"No single open pull request for branch {branch}. Nothing done.")
        return 0
    label = f"#{pr['number']} ({pr['title']})"
    commits = json.loads(gh("api", f"repos/{repo}/pulls/{pr['number']}/commits").stdout)

    # A dry run names a pull request by number, usually one that is already
    # merged, so "is it open" and "which commit was tested" are not asked.
    looked_at = dict(pr, state="open") if dry else pr
    refused = guard(looked_at, commits, repo, default_branch, "" if dry else tested_sha)
    if refused:
        say(f"Left alone: {label}. Reason: {refused}.")
        return 0

    ok, why = decide(commits[0]["commit"]["message"])
    if not ok:
        say(f"Left for you: {label}. {why[0].upper() + why[1:]}.")
        return 0
    if dry:
        say(f"Dry run: would merge {label}. {why}. Would then start {then_run or 'nothing'} on {default_branch}.")
        return 0

    merged = gh("pr", "merge", str(pr["number"]), "--repo", repo, "--merge",
                "--match-head-commit", pr["head"]["sha"], check=False)
    if merged.returncode != 0:
        # The branch rules said no: usually it is behind the default branch and
        # Dependabot will rebase it, which runs the tests and this again.
        say(f"Not merged yet: {label}. GitHub said: {merged.stderr.strip()[:300]}")
        return 0
    say(f"Merged {label}. {why}.")

    if then_run:
        started = gh("workflow", "run", then_run, "--repo", repo, "--ref", default_branch, check=False)
        if started.returncode != 0:
            say(f"Merged, but could not start {then_run} on {default_branch}: {started.stderr.strip()[:300]}", "error")
            return 1
        say(f"Started {then_run} on {default_branch}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
