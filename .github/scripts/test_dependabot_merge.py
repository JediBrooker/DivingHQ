"""Tests for dependabot_merge.py. Run: python3 .github/scripts/test_dependabot_merge.py

The messages are real ones Dependabot wrote on 29 Dec 2026, shortened.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dependabot_merge as dm  # noqa: E402

SINGLE = """Bump qs from 6.15.2 to 6.17.2

Bumps [qs](https://github.com/ljharb/qs) from 6.15.2 to 6.17.2.
- [Changelog](https://github.com/ljharb/qs/blob/main/CHANGELOG.md)
- [Commits](https://github.com/ljharb/qs/compare/v6.15.2...v6.17.2)

---
updated-dependencies:
- dependency-name: qs
  dependency-version: 6.17.2
  dependency-type: indirect
...

Signed-off-by: dependabot[bot] <support@github.com>"""

GROUPED = """Bump @vue/server-renderer and vue

Bumps [@vue/server-renderer](https://github.com/vuejs/core/tree/HEAD/packages/server-renderer) to 3.5.48 and updates ancestor dependency [vue](https://github.com/vuejs/core). These dependencies need to be updated together.


Updates `@vue/server-renderer` from 3.5.34 to 3.5.48
- [Release notes](https://github.com/vuejs/core/releases)

Updates `vue` from 3.5.34 to 3.5.48
- [Release notes](https://github.com/vuejs/core/releases)

---
updated-dependencies:
- dependency-name: "@vue/server-renderer"
  dependency-version: 3.5.48
  dependency-type: indirect
- dependency-name: vue
  dependency-version: 3.5.48
  dependency-type: direct:production
...

Signed-off-by: dependabot[bot] <support@github.com>"""

MAJOR_IN_GROUP = """Bump tar and @capacitor/cli

Bumps [tar](https://github.com/isaacs/node-tar) to 8.2.3 and updates ancestor dependency [@capacitor/cli](https://github.com/ionic-team/capacitor).


Updates `tar` from 7.5.22 to 8.2.3
- [Release notes](https://github.com/isaacs/node-tar/releases)

Updates `@capacitor/cli` from 8.5.2 to 8.7.2
- [Release notes](https://github.com/ionic-team/capacitor/releases)

---
updated-dependencies:
- dependency-name: tar
  dependency-version: 8.2.3
  dependency-type: indirect
- dependency-name: "@capacitor/cli"
  dependency-version: 8.7.2
  dependency-type: direct:development
...

Signed-off-by: dependabot[bot] <support@github.com>"""


def message(changes, declared=None, style="updates"):
    """A Dependabot-shaped message for (name, old, new) triples."""
    lines = ["Bump things", ""]
    for name, old, new in changes:
        if style == "bumps":
            lines.append(f"Bumps [{name}](https://example.invalid/{name}) from {old} to {new}.")
        else:
            lines.append(f"Updates `{name}` from {old} to {new}")
    lines += ["", "---", "updated-dependencies:"]
    for name in declared if declared is not None else [c[0] for c in changes]:
        lines += [f'- dependency-name: "{name}"', "  dependency-type: indirect"]
    lines += ["...", "", "Signed-off-by: dependabot[bot] <support@github.com>"]
    return "\n".join(lines)


class Changes(unittest.TestCase):
    def test_single_update_is_read_once(self):
        self.assertEqual(dm.changes(SINGLE), [("qs", "6.15.2", "6.17.2")])

    def test_grouped_update_lists_every_library(self):
        self.assertEqual(
            dm.changes(GROUPED),
            [("@vue/server-renderer", "3.5.34", "3.5.48"), ("vue", "3.5.34", "3.5.48")],
        )

    def test_declared_names_come_from_the_metadata_block(self):
        self.assertEqual(dm.declared(GROUPED), ["@vue/server-renderer", "vue"])
        self.assertEqual(dm.declared(SINGLE), ["qs"])

    def test_no_metadata_block_declares_nothing(self):
        self.assertEqual(dm.declared("Bump qs from 1.0.0 to 1.0.1\n"), [])


class Jump(unittest.TestCase):
    def test_patch_and_minor_are_small(self):
        self.assertEqual(dm.jump("6.15.2", "6.15.3"), "patch")
        self.assertEqual(dm.jump("6.15.2", "6.17.2"), "minor")
        self.assertEqual(dm.jump("v1.2.1", "v1.3.0"), "minor")

    def test_new_first_number_is_major(self):
        self.assertEqual(dm.jump("7.5.22", "8.2.3"), "major")

    def test_zero_versions_treat_the_second_number_as_major(self):
        self.assertEqual(dm.jump("0.35.3", "0.35.5"), "patch")
        self.assertEqual(dm.jump("0.35.3", "0.36.0"), "major")

    def test_zero_zero_versions_treat_any_change_as_major(self):
        self.assertEqual(dm.jump("0.0.3", "0.0.4"), "major")

    def test_going_backwards_or_nowhere_is_not_an_update(self):
        self.assertEqual(dm.jump("2.0.8", "2.0.7"), "unknown")
        self.assertEqual(dm.jump("2.0.8", "2.0.8"), "unknown")

    def test_versions_it_cannot_read_are_unknown(self):
        self.assertEqual(dm.jump("latest", "1.0.0"), "unknown")
        self.assertEqual(dm.jump("1.0", "1.1"), "unknown")
        self.assertEqual(dm.jump("abc1234", "def5678"), "unknown")

    def test_prerelease_targets_are_unknown(self):
        self.assertEqual(dm.jump("1.2.3", "1.3.0-beta.1"), "unknown")


class Decide(unittest.TestCase):
    def test_single_minor_update_merges(self):
        ok, why = dm.decide(SINGLE)
        self.assertTrue(ok, why)
        self.assertIn("qs 6.15.2 to 6.17.2", why)

    def test_grouped_small_updates_merge(self):
        self.assertTrue(dm.decide(GROUPED)[0])

    def test_one_major_jump_holds_the_whole_request(self):
        ok, why = dm.decide(MAJOR_IN_GROUP)
        self.assertFalse(ok)
        self.assertIn("tar 7.5.22 to 8.2.3", why)
        self.assertIn("major", why)

    def test_bumps_style_line_alone_is_enough(self):
        self.assertTrue(dm.decide(message([("left-pad", "1.0.0", "1.0.1")], style="bumps"))[0])

    def test_nothing_readable_holds(self):
        ok, why = dm.decide("Update dependencies\n\nSigned-off-by: someone")
        self.assertFalse(ok)
        self.assertIn("could not read", why)

    def test_a_declared_library_with_no_versions_holds(self):
        ok, why = dm.decide(message([("a", "1.0.0", "1.0.1")], declared=["a", "b"]))
        self.assertFalse(ok)
        self.assertIn("b", why)

    def test_missing_metadata_block_holds(self):
        ok, why = dm.decide("Bump qs from 6.15.2 to 6.17.2\n\nBumps [qs](https://x.invalid) from 6.15.2 to 6.17.2.\n")
        self.assertFalse(ok)
        self.assertIn("metadata", why)

    def test_unreadable_version_holds(self):
        ok, why = dm.decide(message([("a", "abc1234", "def5678")]))
        self.assertFalse(ok)
        self.assertIn("a abc1234 to def5678", why)


class PullRequestGuards(unittest.TestCase):
    """guard() looks at what GitHub says about the pull request, before any merge."""

    def pr(self, **over):
        pr = {
            "number": 7,
            "state": "open",
            "draft": False,
            "user": {"login": "dependabot[bot]", "id": dm.DEPENDABOT_ID, "type": "Bot"},
            "head": {"sha": "a" * 40, "ref": "dependabot/npm_and_yarn/qs-6.17.2", "repo": {"full_name": "o/r"}},
            "base": {"ref": "main", "repo": {"full_name": "o/r"}},
        }
        pr.update(over)
        return pr

    def commits(self, n=1, login="dependabot[bot]", verified=True, committer="web-flow", sha="a" * 40):
        return [
            {"sha": sha, "author": {"login": login, "id": dm.DEPENDABOT_ID if login == "dependabot[bot]" else 1},
             "committer": {"login": committer, "id": dm.GITHUB_WEB_ID if committer == "web-flow" else 1},
             "commit": {"message": SINGLE, "verification": {"verified": verified}}}
            for _ in range(n)
        ]

    def check(self, pr=None, commits=None, sha="a" * 40):
        return dm.guard(pr or self.pr(), commits if commits is not None else self.commits(), "o/r", "main", sha)

    def test_a_plain_dependabot_request_passes(self):
        self.assertIsNone(self.check())

    def test_someone_else_as_author_is_refused(self):
        why = self.check(pr=self.pr(user={"login": "mallory", "id": 5, "type": "User"}))
        self.assertIn("not opened by Dependabot", why)

    def test_a_lookalike_name_with_another_id_is_refused(self):
        why = self.check(pr=self.pr(user={"login": "dependabot[bot]", "id": 5, "type": "Bot"}))
        self.assertIn("not opened by Dependabot", why)

    def test_a_fork_is_refused(self):
        head = {"sha": "a" * 40, "ref": "dependabot/x", "repo": {"full_name": "mallory/r"}}
        self.assertIn("another repository", self.check(pr=self.pr(head=head)))

    def test_a_deleted_fork_is_refused(self):
        head = {"sha": "a" * 40, "ref": "dependabot/x", "repo": None}
        self.assertIn("another repository", self.check(pr=self.pr(head=head)))

    def test_a_different_target_branch_is_refused(self):
        base = {"ref": "release", "repo": {"full_name": "o/r"}}
        self.assertIn("release", self.check(pr=self.pr(base=base)))

    def test_closed_or_draft_is_refused(self):
        self.assertIn("not open", self.check(pr=self.pr(state="closed")))
        self.assertIn("draft", self.check(pr=self.pr(draft=True)))

    def test_tests_ran_on_an_older_commit_is_refused(self):
        self.assertIn("newer commit", self.check(sha="b" * 40))

    def test_an_extra_commit_is_refused(self):
        self.assertIn("more than one commit", self.check(commits=self.commits(2)))

    def test_a_commit_by_someone_else_is_refused(self):
        self.assertIn("not written by Dependabot", self.check(commits=self.commits(login="mallory")))

    def test_an_unsigned_commit_is_refused(self):
        self.assertIn("not signed", self.check(commits=self.commits(verified=False)))

    def test_a_commit_not_made_through_github_is_refused(self):
        self.assertIn("not made by GitHub", self.check(commits=self.commits(committer="mallory")))

    def test_a_commit_that_is_not_the_head_is_refused(self):
        self.assertIn("does not match", self.check(commits=self.commits(sha="c" * 40)))

    def test_no_tested_commit_is_refused_when_one_is_required(self):
        why = dm.guard(self.pr(), self.commits(), "o/r", "main", "", need_tested=True)
        self.assertIn("which commit the tests ran on", why)

    def test_the_daily_check_needs_no_tested_commit(self):
        self.assertIsNone(dm.guard(self.pr(), self.commits(), "o/r", "main", "", need_tested=False))

    def test_no_commits_is_refused(self):
        self.assertIn("no commits", self.check(commits=[]))


class Files(unittest.TestCase):
    def test_package_files_anywhere_pass(self):
        self.assertIsNone(dm.files_ok(["package-lock.json", "package.json", "ops/watch/package-lock.json"]))

    def test_any_other_file_is_refused(self):
        self.assertIn("server.js", dm.files_ok(["package-lock.json", "server.js"]))
        self.assertIn(".github/workflows/ci.yml", dm.files_ok([".github/workflows/ci.yml"]))

    def test_a_lookalike_name_is_refused(self):
        self.assertIn("evil-package.json", dm.files_ok(["evil-package.json"]))

    def test_no_files_is_refused(self):
        self.assertIn("no files", dm.files_ok([]))


class Ecosystem(unittest.TestCase):
    def test_npm_branches_are_recognised(self):
        self.assertEqual(dm.ecosystem("dependabot/npm_and_yarn/qs-6.17.2"), "npm_and_yarn")
        self.assertEqual(dm.ecosystem("dependabot/npm_and_yarn/multi-d50aa93f2a"), "npm_and_yarn")

    def test_other_branches_are_named_or_empty(self):
        self.assertEqual(dm.ecosystem("dependabot/docker/node-22"), "docker")
        self.assertEqual(dm.ecosystem("feature/x"), "")


class Age(unittest.TestCase):
    NOW = "2026-12-29T10:00:00Z"

    def times(self, **published):
        return lambda name: {"qs": published}.get(name)

    def test_old_enough_counts_whole_days(self):
        self.assertTrue(dm.old_enough("2026-12-26T09:59:59.000Z", self.NOW, 3))
        self.assertFalse(dm.old_enough("2026-12-26T10:00:01.000Z", self.NOW, 3))

    def test_a_date_it_cannot_read_is_not_old_enough(self):
        self.assertFalse(dm.old_enough("yesterday", self.NOW, 3))
        self.assertFalse(dm.old_enough(None, self.NOW, 3))

    def test_a_release_from_the_future_is_not_old_enough(self):
        self.assertFalse(dm.old_enough("2027-01-05T00:00:00Z", self.NOW, 3))

    def test_every_new_version_old_enough_passes(self):
        look = self.times(**{"6.17.2": "2026-12-01T00:00:00.000Z"})
        self.assertIsNone(dm.too_new([("qs", "6.15.2", "6.17.2")], look, self.NOW, 3))

    def test_a_fresh_release_is_named_with_its_age(self):
        look = self.times(**{"6.17.2": "2026-12-28T10:00:00.000Z"})
        why = dm.too_new([("qs", "6.15.2", "6.17.2")], look, self.NOW, 3)
        self.assertIn("qs 6.17.2", why)
        self.assertIn("1 day", why)

    def test_a_version_the_registry_does_not_list_holds(self):
        why = dm.too_new([("qs", "6.15.2", "6.17.2")], self.times(), self.NOW, 3)
        self.assertIn("could not find when qs 6.17.2 was published", why)

    def test_a_registry_that_does_not_answer_holds(self):
        def broken(name):
            raise OSError("no network")
        why = dm.too_new([("qs", "6.15.2", "6.17.2")], broken, self.NOW, 3)
        self.assertIn("could not find when qs 6.17.2 was published", why)

    def test_zero_days_switches_the_wait_off(self):
        self.assertIsNone(dm.too_new([("qs", "6.15.2", "6.17.2")], self.times(), self.NOW, 0))


class Mode(unittest.TestCase):
    """Only a finished test run or the daily check may merge; anything else is a dry run."""

    def test_a_finished_test_run_merges(self):
        self.assertEqual(dm.mode("workflow_run", ""), "tested")

    def test_the_daily_check_merges(self):
        self.assertEqual(dm.mode("schedule", ""), "sweep")

    def test_a_manual_start_is_always_a_dry_run(self):
        self.assertEqual(dm.mode("workflow_dispatch", "12"), "dry")
        self.assertEqual(dm.mode("workflow_dispatch", ""), "dry")
        self.assertEqual(dm.mode("workflow_dispatch", "   "), "dry")

    def test_an_unknown_event_is_a_dry_run(self):
        self.assertEqual(dm.mode("push", ""), "dry")
        self.assertEqual(dm.mode("", ""), "dry")


class Printing(unittest.TestCase):
    def test_a_title_cannot_start_a_new_workflow_command(self):
        out = dm.clean("Bump x\n::error::gotcha\r%0A")
        self.assertNotIn("\n", out)
        self.assertNotIn("\r", out)
        self.assertNotIn("%0A", out)
        self.assertNotIn("::", out)

    def test_a_title_cannot_break_out_of_its_code_span(self):
        self.assertNotIn("`", dm.clean("Bump `x` [link](http://evil.invalid)"))

    def test_an_ordinary_title_is_unchanged(self):
        self.assertEqual(dm.clean("Bump qs from 6.15.2 to 6.17.2"), "Bump qs from 6.15.2 to 6.17.2")


class RealMessages(unittest.TestCase):
    """Every request Dependabot opened on 29 Dec 2026, when the fixtures are at hand."""

    def test_only_the_tar_major_jump_is_held(self):
        folder = os.environ.get("DEPENDABOT_FIXTURES")
        if not folder:
            self.skipTest("set DEPENDABOT_FIXTURES to a folder of commit messages")
        held = sorted(n for n in os.listdir(folder) if not dm.decide(open(os.path.join(folder, n)).read())[0])
        self.assertEqual(held, ["DivingHQ-165.txt"])
        self.assertEqual(len(os.listdir(folder)), 24)


if __name__ == "__main__":
    unittest.main(verbosity=0)
