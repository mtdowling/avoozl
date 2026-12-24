"""Exercise the Git boundary against disposable remotes. GitHub is a test double."""
import os
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skill/scripts/internal"))
import local_land as land
import local_queue as local

git = land.git
REPO = "example/project"
reconcile = land.reconcile
CONFIG = """## Avoozl settings

- INTEGRATION_MODE: local
- LOCAL_VALIDATE: scripts/check
- LOCAL_BATCH_MAX: 4
"""
VALIDATOR = """#!/bin/sh
set -eu
test "$(git rev-parse HEAD)" = "$2"
git merge-base --is-ancestor "$1" "$2"
test -z "$(git status --porcelain)"
test -z "${GH_TOKEN:-}"
test -z "$(git remote)"
if test -f unavailable; then exit 2; fi
if test -f dirty; then echo edited >> good; fi
if test -f first && test -f second; then exit 1; fi
test ! -e bad
"""


class ReviewSettings(unittest.TestCase):
    def test_only_an_explicit_setting_waives_review(self):
        section = "## Avoozl settings\n"
        for text in ("## Example\n- REVIEW_MODE: waived", "```md\n- REVIEW_MODE: waived\n```",
                     "    - REVIEW_MODE: waived", "- `REVIEW_MODE: waived"):
            self.assertNotIn("REVIEW_MODE", land.parse_settings(section + text))
        for text in ("- REVIEW_MODE: waived", "- `REVIEW_MODE`: `waived`"):
            self.assertEqual(land.parse_settings(section + text), {"REVIEW_MODE": "waived"})

    def test_malformed_settings(self):
        for text in ("off", "", "waived\n- REVIEW_MODE: required", "`waived"):
            with self.assertRaisesRegex(ValueError, "REVIEW_MODE"):
                land.parse_settings("## Avoozl settings\n- REVIEW_MODE: " + text)


class Integration(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(tmp.name)
        self.start_patch(patch.dict(os.environ, dict(GH_TOKEN="not-inherited",
            GIT_AUTHOR_EMAIL="dev@example.org", GIT_AUTHOR_NAME="Dev",
            GIT_COMMITTER_EMAIL="dev@example.org", GIT_COMMITTER_NAME="Dev")))
        git("init", "--bare", "-q", "remote")
        git("init", "-q", "-b", "main", "work")
        os.chdir("work")
        git("remote", "add", "origin", str(Path("../remote").resolve()))
        Path("AGENTS.md").write_text(CONFIG)
        Path("scripts").mkdir()
        self.script(VALIDATOR)
        git("add", ".")
        git("commit", "-qm", "Initial")
        git("push", "-q", "origin", "main")
        self.base = git("rev-parse", "HEAD")
        self.q = local.Queue(REPO, "main")
        self.prs = {}
        self.status = "success"
        self.start_patch(patch.object(land, "pull", side_effect=lambda repo, n: self.prs[n]))
        self.start_patch(patch.object(land, "api", side_effect=lambda repo, path:
            {"statuses": [{"state": self.status, "context": "review", "id": 10}]}))
        self.closed = self.start_patch(patch.object(land, "reconcile"))

    def start_patch(self, obj):
        self.addCleanup(obj.stop)
        return obj.start()

    def script(self, code):
        Path("scripts/check").write_text(code)
        Path("scripts/check").chmod(0o755)

    def add(self, number, name, replace=False, branch=None):
        branch = branch or f"fix/test/p{number}"
        git("checkout", "-qb", branch, "main")
        if branch.startswith("phase/"):
            spec = Path("specs/todo/phases.md")
            spec.write_text(spec.read_text().replace("[ ]", "[x]", 4))
        else:
            Path(name).write_text(str(number))
        if replace:
            self.script("#!/bin/sh\nexit 0\n")
            Path("AGENTS.md").write_text("## Avoozl settings\n- INTEGRATION_MODE: github\n")
        git("add", ".")
        git("commit", "-qm", name)
        git("push", "-q", "origin", branch)
        sha = git("rev-parse", "HEAD")
        git("checkout", "-q", "main")
        self.prs[number] = dict(number=number, headRefName=branch, headRefOid=sha,
            state="OPEN", title=name, isCrossRepository=False, baseRefName="main",
            labels=[], autoMergeRequest=None, reviewDecision="")
        return self.q.enqueue(number, sha, "test")

    def test_batch_and_linked_worker(self):
        item = self.add(1, "good")
        git("worktree", "add", "-q", "--detach", "../worker", "HEAD")
        os.chdir("../worker")
        worker = local.Queue(REPO, "main")
        self.assertEqual(worker.enqueue(1, item["head"], "other"), item)
        with local.lock(self.q.root / "integrator.lock"):
            with self.assertRaises(OSError):
                worker.integrate()
        os.chdir("../work")
        self.add(2, "better")
        receipt, = self.q.integrate()["receipts"]
        self.assertEqual(receipt["changes"], [1, 2])
        self.assertEqual(receipt["result"], "landed")
        self.assertEqual(land.fetch("main"), receipt["candidate"])
        self.assertEqual(git("rev-list", "--reverse", self.base + "..origin/main").splitlines(),
                         receipt["commits"])
        self.assertEqual(self.q.integrate()["receipts"], [receipt])
        self.assertEqual(self.closed.call_count, 2)
        self.assertEqual(git("rev-parse", "HEAD"), self.base)

    def test_split_and_base_validator(self):
        self.add(1, "good")
        self.add(2, "bad", replace=True)
        self.add(3, "better")
        result = self.q.integrate()
        self.assertEqual([e["state"] for e in result["entries"]], ["landed", "failed", "landed"])
        self.assertEqual(git("ls-tree", "origin/main", "--", "bad"), "")
        self.assertEqual(self.closed.call_count, 2)

    def test_retry_and_dirty(self):
        self.add(1, "unavailable")
        self.add(2, "dirty")
        self.assertEqual(len(self.q.integrate()["receipts"]), 2)
        self.assertEqual(land.fetch("main"), self.base)
        self.add(3, "dirty")
        self.assertEqual(self.q.integrate()["entries"][-1]["state"], "failed")
        self.closed.assert_not_called()

    def test_concurrent_trunk(self):
        self.add(1, "good")
        real = local.validate
        def advance(*args):
            if git("rev-parse", "HEAD") == self.base:
                git("commit", "--allow-empty", "-qm", "Concurrent")
                git("push", "-q", "origin", "main")
            return real(*args)
        with patch.object(local, "validate", advance):
            first, second = self.q.integrate()["receipts"]
        self.assertEqual(first["result"], "superseded")
        self.assertEqual(second["base"], git("rev-parse", "HEAD"))
        self.assertEqual(land.fetch("main"), second["candidate"])
        self.assertNotEqual(first["candidate"], second["candidate"])
        self.assertEqual(second["result"], "landed")

    def test_policy_change_during_validation(self):
        self.add(1, "good")
        real = local.validate
        def hold(*args):
            self.prs[1]["labels"].append({"name": "hold"})
            return real(*args)
        with patch.object(local, "validate", hold):
            self.assertEqual(self.q.integrate()["entries"][0]["state"], "blocked")
        self.assertEqual(land.fetch("main"), self.base)
        self.prs[1]["labels"] = []
        self.q.enqueue(1, self.prs[1]["headRefOid"], "new")
        self.status = "failure"
        self.assertEqual(self.q.integrate()["entries"][0]["state"], "blocked")
        self.closed.assert_not_called()

    def test_recover_after_push(self):
        self.add(1, "good")
        with patch.object(self.q, "track", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            self.q.integrate()
        tip = land.fetch("main")
        self.assertNotEqual(tip, self.base)
        with patch.object(land, "push", side_effect=AssertionError):
            receipt, = self.q.integrate()["receipts"]
        self.assertEqual(receipt["candidate"], tip)
        self.closed.assert_called_once()

    def test_repeat_interrupted_validation(self):
        self.add(1, "bad")
        with patch.object(local, "validate", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            self.q.integrate()
        self.assertEqual([r["result"] for r in self.q.integrate()["receipts"]],
                         ["interrupted", "failed"])
        self.assertEqual(land.fetch("main"), self.base)

    def test_modes(self):
        for config in ("", "## Avoozl settings\n- INTEGRATION_MODE: github\n",
                       "```markdown\n" + CONFIG + "```\n", "~~~~\n" + CONFIG + "~~~~\n"):
            Path("AGENTS.md").write_text(config)
            git("commit", "-qam", "Default")
            self.assertEqual(land.policy("HEAD"), {})
        for config in ("- INTEGRATION_MODE: typo", "- INTEGRATION_MODE: local",
                       CONFIG + "- LOCAL_BATCH_MAX: 0"):
            Path("AGENTS.md").write_text("## Avoozl settings\n" + config)
            git("commit", "-qam", "Invalid")
            with self.assertRaises(ValueError):
                land.policy("HEAD")

    def set_review_mode(self, mode):
        Path("AGENTS.md").write_text(CONFIG + f"- `REVIEW_MODE`: {mode}\n")
        git("commit", "-qam", "Change review policy")
        git("push", "-q", "origin", "main")

    def test_only_the_base_can_waive_review(self):
        self.status = "failure"
        Path("AGENTS.md").write_text(CONFIG + "- REVIEW_MODE: waived\n")
        with self.assertRaisesRegex(land.Refused, "no passing review"):
            self.add(1, "unreviewed")
        self.set_review_mode("waived")
        with patch.object(land, "api", side_effect=AssertionError("unexpected status read")):
            entry = self.add(2, "good")
            self.assertIsNone(entry["review"])
            self.assertEqual(entry["review_mode"], "waived")
            self.assertEqual(self.q.integrate()["entries"][0]["state"], "landed")
            self.add(3, "bad")
            self.assertEqual(self.q.integrate()["entries"][-1]["state"], "failed")

    def test_waiver_keeps_holds_and_github_decisions(self):
        self.set_review_mode("waived")
        entry = self.add(1, "good")
        for fields in (dict(labels=[{"name": "hold"}]), dict(reviewDecision="REVIEW_REQUIRED"),
                       dict(reviewDecision="CHANGES_REQUESTED"), dict(headRefOid="moved")):
            with patch.dict(self.prs[1], fields), self.assertRaises(land.Refused):
                land.check(REPO, "main", entry, "waived")

    def test_reenable_review_with_queued_waiver(self):
        self.set_review_mode("waived")
        self.add(1, "good")
        self.set_review_mode("required")
        entry, = self.q.integrate()["entries"]
        self.assertEqual(entry["state"], "blocked")
        self.assertIn("policy changed", entry["reason"])
        self.closed.assert_not_called()

    def test_draft_retargeted_after_push(self):
        item = self.add(1, "good")
        self.prs[1]["baseRefName"] = "release"
        with self.assertRaises(land.Refused):
            reconcile(REPO, item, self.base)

    def test_setup_reports_incompatible_rules(self):
        for rule in ("merge_queue", "pull_request", "required_status_checks"):
            with patch.object(land, "api", side_effect=[{"permissions": {"push": True}},
                                                       [{"type": rule}]]):
                with self.assertRaisesRegex(ValueError, rule):
                    land.setup(REPO, "main")

    def test_defaults_to_a_single_change(self):
        Path("AGENTS.md").write_text(CONFIG.split("- LOCAL_BATCH_MAX")[0].replace(
            "INTEGRATION_MODE: local", "`INTEGRATION_MODE`: `local`"))
        git("commit", "-qam", "Use the default batch limit")
        self.assertEqual(land.policy("HEAD"), {"validator": "scripts/check", "batch": 1,
                                                "review_mode": "required"})

    def queue_phase(self):
        spec = Path("specs/todo/phases.md")
        spec.parent.mkdir(parents=True)
        template = (Path(__file__).resolve().parent / "graph" / spec).read_text()
        spec.write_text(template.replace("Both suites pass.", "Both suites pass.\n      Port decoding."))
        git("add", ".")
        git("commit", "-qm", "Add phases")
        git("push", "-q", "origin", "main")
        self.add(1, "Protocols", branch="phase/phases/p1")
        return spec

    def test_revised_phase_needs_a_new_head(self):
        spec = self.queue_phase()
        spec.write_text(spec.read_text().replace("Port decoding.", "Port decoding and encoding."))
        git("commit", "-qam", "Require encoding too")
        git("push", "-q", "origin", "main")
        result = self.q.integrate()
        self.assertEqual(result["entries"][0]["state"], "blocked")
        self.assertIn("spec changed", result["entries"][0]["reason"])
        self.assertEqual(land.fetch("main"), git("rev-parse", "HEAD"))
        self.closed.assert_not_called()

    def test_progress_from_trunk_after_squash(self):
        self.queue_phase()
        self.assertEqual(self.q.integrate()["entries"][0]["state"], "landed")
        Path("state.json").write_text('{"claims":[]}')
        ready = land.run("sh", land.HERE / "ready", "state.json", "origin/main")
        self.assertEqual(ready, "open specs/todo/phases.md p2")

    def test_interaction(self):
        self.add(1, "first")
        self.add(2, "second")
        states = [e["state"] for e in self.q.integrate()["entries"]]
        self.assertEqual(states, ["landed", "conflict"])

    def test_changed_source(self):
        self.add(1, "good")
        self.prs[1]["headRefOid"] = self.base
        self.assertEqual(self.q.integrate()["entries"][0]["state"], "blocked")
        self.assertEqual(land.fetch("main"), self.base)

    def test_arrivals_form_the_next_batch(self):
        self.add(1, "good")
        real = local.validate
        def arrive(*args):
            if len(self.prs) == 1:
                self.add(2, "two")
                self.add(3, "three")
                self.add(4, "four")
                self.add(5, "five")
            return real(*args)
        with patch.object(local, "validate", arrive):
            first, second = self.q.integrate()["receipts"]
        self.assertEqual(first["changes"], [1])
        self.assertEqual(second["changes"], [2, 3, 4, 5])
        self.assertEqual(first["candidate"], second["base"])
        self.assertEqual(land.fetch("main"), second["candidate"])

    def test_switch_back_ignores_pending_work(self):
        self.add(1, "good")
        Path("AGENTS.md").write_text("")
        git("commit", "-qam", "Return to GitHub")
        git("push", "-q", "origin", "main")
        with self.assertRaisesRegex(ValueError, "GitHub mode"):
            self.q.integrate()
        self.assertEqual(land.fetch("main"), git("rev-parse", "HEAD"))

    def test_job_identity(self):
        record = dict(candidate=self.base, attempt=1, run=4, job=7, exit=0)
        run = dict(head_sha=self.base, run_attempt=1, repository={"full_name": REPO})
        job = dict(head_sha=self.base, run_attempt=1, run_id=4, name="Linux",
                   created_at="2026-01-01T00:00:00Z", started_at="2026-01-01T00:02:00Z",
                   completed_at="2026-01-01T00:02:07Z", conclusion="success")
        with patch.object(land, "api", side_effect=[run, job, run, dict(job, run_id=3)]):
            local.hosted(REPO, record)
            self.assertIs(record["agrees"], True)
            self.assertEqual(record["queueSeconds"], 120)
            self.assertEqual(record["hostedSeconds"], 7)
            with self.assertRaises(ValueError):
                local.hosted(REPO, record)

    def test_shadow_is_read_only(self):
        item = self.add(1, "good")
        # Advance trunk after the PR branches off. Its validator needs both
        # commits even though neither commit is an ancestor of the other.
        self.script('#!/bin/sh\ngit diff --check "$1" "$2"\n')
        git("commit", "-qam", "Check the diff")
        git("push", "-q", "origin", "main")
        self.base = git("rev-parse", "HEAD")
        pr = dict(self.prs[1], isDraft=False)
        workflow = dict(head_sha=item["head"], run_attempt=1, event="pull_request",
                        repository={"full_name": REPO}, conclusion="failure",
                        created_at="2026-01-01T00:00:00Z", run_started_at="2026-01-01T00:01:00Z",
                        updated_at="2026-01-01T00:01:03Z")
        actual = land.run
        def run(*args, **kwargs):
            if args[0] == "sh" and args[1] == land.HERE / "state":
                return json.dumps(dict(prs=[pr], base={"oid": self.base}))
            return actual(*args, **kwargs)
        with patch.object(land, "run", run), patch.object(land, "api", return_value=workflow):
            receipt = local.shadow(self.q, 1, 123, "scripts/check")
            self.assertEqual(receipt["exit"], 0)
            self.assertIs(receipt["agrees"], False)
            self.assertEqual(receipt["queueSeconds"], 60)
            self.assertEqual(receipt["hostedSeconds"], 3)
            workflow["run_attempt"] += 1
            with self.assertRaises(ValueError):
                local.hosted(REPO, receipt)
        self.assertEqual(self.q.status()["receipts"], [])
        self.assertEqual(land.fetch("main"), self.base)
        self.closed.assert_not_called()

    def test_shadow_exit_contract(self):
        run = dict(head_sha=self.base, run_attempt=1, repository={"full_name": REPO},
                   created_at=None, run_started_at=None, updated_at=None)
        record = dict(candidate=self.base, attempt=1, run=4)
        for hosted, code, agrees in (("failure", 3, True), ("success", 3, False),
                                     ("failure", 2, None), ("cancelled", 1, None)):
            with self.subTest(hosted=hosted, code=code), patch.object(
                    land, "api", return_value=dict(run, conclusion=hosted)):
                record["exit"] = code
                local.hosted(REPO, record)
                self.assertIs(record["agrees"], agrees)


if __name__ == "__main__":
    unittest.main()
