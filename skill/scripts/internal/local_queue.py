"""One coordinating clone. Never take landing authority from a saved result."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid

import local_land as land


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as tmp:
        json.dump(value, tmp, indent=2)
        tmp.write("\n")
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)


def records(folder):
    return [json.loads(p.read_text()) for p in sorted(folder.glob("*.json"))]


@contextlib.contextmanager
def lock(path, wait=False):
    # The kernel releases the lock on exit, even after a crash.
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as file:
        file.seek(0)
        flags = fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB
        fcntl.flock(file, flags)
        file.truncate(0)
        file.write(str(os.getpid()).encode())
        file.flush()
        yield


def validate(base, candidate, script, log):
    """Run the base's executable in a clean, detached, credential-free checkout."""
    with tempfile.TemporaryDirectory() as folder, log.open("wb") as output:
        root = Path(folder)
        checkout = root / "source"
        land.git("init", "-q", checkout)
        # In a PR shadow run the latest base need not be in the PR's history.
        land.git("fetch", "-q", "--no-tags", str(Path.cwd()), candidate, base, cwd=checkout)
        land.git("checkout", "-q", "--detach", candidate, cwd=checkout)
        validator = root / "validate"
        validator.write_bytes(script)
        validator.chmod(0o700)
        env = {k: os.environ[k] for k in ("PATH", "LANG", "TMPDIR", "SYSTEMROOT", "TEMP", "TMP")
               if k in os.environ}
        env.update(HOME=folder, USERPROFILE=folder, GIT_TERMINAL_PROMPT="0")
        def clean():
            return (land.git("rev-parse", "HEAD", cwd=checkout) == candidate
                    and not land.git("status", "--porcelain", cwd=checkout))
        if not clean():
            raise ValueError("dirty candidate before validation")
        try:
            result = subprocess.run([validator, base, candidate], cwd=checkout, env=env,
                                    stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT)
        except OSError as error:
            output.write(str(error).encode())
            return 2
        if not clean():
            output.write(b"\nvalidator changed candidate or left an unclean checkout\n")
            return 1
        return result.returncode


class Queue:
    def __init__(self, repo, branch):
        self.repo, self.branch = repo, branch
        common = Path(land.git("rev-parse", "--git-common-dir")).resolve()
        key = hashlib.sha256((repo.lower() + "\n" + branch).encode()).hexdigest()
        self.root = common / "avoozl" / "integration" / key
        self.entries = self.root / "entries"
        self.receipts = self.root / "receipts"

    def base(self):
        sha = land.fetch(self.branch)
        options = land.policy(sha)
        if not options:
            raise ValueError("GitHub mode, local integration is disabled")
        return sha, options

    def entry(self, item, state, **fields):
        item.update(state=state, **fields)
        save(self.entries / (item["key"] + ".json"), item)

    def enqueue(self, number, head, session):
        _, options = self.base()
        item = land.inspect(self.repo, self.branch, number, head, options["review_mode"])
        key = f"{number}-{head}"
        with lock(self.root / "enqueue.lock", wait=True):
            path = self.entries / (key + ".json")
            if path.exists():
                old = json.loads(path.read_text())
                if old["state"] in ("pending", "landed"):
                    return old
            item.update(key=key, queued=time.time_ns(), session=session,
                        repository=self.repo, branch=self.branch)
            self.entry(item, "pending")
        return item

    def recover(self):
        tip, _ = self.base()
        for receipt in records(self.receipts):
            if receipt["result"] not in ("pushing", "tracking"):
                continue
            if not land.contains(tip, receipt["candidate"]):
                if receipt["result"] == "tracking":
                    raise ValueError("confirmed landing is missing from trunk")
                self.record(receipt, "superseded")
                continue
            self.track(receipt)

    def record(self, receipt, result):
        receipt["result"] = result
        save(self.receipts / (receipt["id"] + ".json"), receipt)

    def track(self, receipt):
        self.record(receipt, "tracking")
        remaining = {}
        for item, commit in zip(receipt["entries"], receipt["commits"]):
            self.entry(item, "landed", commit=commit, candidate=receipt["candidate"])
            try:
                land.reconcile(self.repo, item, commit)
            except (land.Refused, subprocess.CalledProcessError) as error:
                remaining[item["pr"]] = str(error)
        receipt["tracking_errors"] = remaining
        self.record(receipt, "tracking" if remaining else "landed")

    def attempt(self, base, options, items, commits):
        script = subprocess.check_output(["git", "show", base + ":" + options["validator"]])
        self.receipts.mkdir(parents=True, exist_ok=True)
        name = str(time.time_ns()) + "-" + uuid.uuid4().hex
        start = time.time()
        log = self.receipts / (name + ".log")
        receipt = dict(version=1, id=name, repository=self.repo, branch=self.branch,
                       base=base, candidate=commits[-1], commits=commits, entries=items,
                       changes=[x["pr"] for x in items], validator=options["validator"],
                       scriptDigest=hashlib.sha256(script).hexdigest(), started=start,
                       waitSeconds=[start - x["queued"] / 1e9 for x in items], log=str(log))
        self.record(receipt, "validating")
        cpu = os.times()
        code = validate(base, commits[-1], script, log)
        receipt.update(exit=code, durationSeconds=time.time() - start, cpuSeconds=child_cpu(cpu))
        self.record(receipt, {0: "passed", 2: "unavailable"}.get(code, "failed"))
        return receipt

    def batch(self, items, depth=0, original=None):
        base, options = self.base()
        original = original or base
        items = items[:options["batch"]]
        commits = []
        parent = base
        for item in items:
            try:
                land.check(self.repo, self.branch, item, options["review_mode"])
                parent = land.squash(parent, item)
                commits.append(parent)
            except land.Refused as error:
                if len(items) == 1:
                    self.entry(item, "blocked", reason=str(error))
                    return
                return self.split(items, depth, original)
        result = self.attempt(base, options, items, commits)
        if result["exit"] == 2:
            result = self.attempt(base, options, items, commits)
        if result["exit"] != 0:
            if len(items) > 1 and result["exit"] != 2:
                return self.split(items, depth, original)
            if len(items) == 1 and result["exit"] != 2 and base != original:
                # A sibling already landed. Compare against the batch's first
                # base before attributing a failure to this worker.
                try:
                    single = land.squash(original, items[0])
                    probe = self.attempt(original, land.policy(original), items, [single])
                    if probe["exit"] == 0:
                        self.record(probe, "isolated-pass")
                        self.entry(items[0], "conflict", log=result["log"], depth=depth)
                        return
                except land.Refused:
                    pass
            for item in items:
                self.entry(item, result["result"], log=result["log"], depth=depth)
            return
        eligible = True
        for item in items:
            try:
                land.check(self.repo, self.branch, item, options["review_mode"])
            except land.Refused as error:
                self.entry(item, "blocked", reason=str(error))
                eligible = False
        if not eligible:
            self.record(result, "invalidated")
            return
        # An intent survives a lost push response. Only this live path pushes.
        self.record(result, "pushing")
        if land.push(self.branch, base, commits[-1]):
            self.track(result)
        else:
            self.record(result, "superseded")

    def split(self, items, depth, original):
        mid = len(items) // 2
        self.batch(items[:mid], depth + 1, original)
        self.batch(items[mid:], depth + 1, original)

    def integrate(self):
        with lock(self.root / "integrator.lock"):
            self.recover()
            for receipt in records(self.receipts):
                if receipt["result"] in ("validating", "passed"):
                    self.record(receipt, "interrupted")
            # Pick up arrivals after each batch. Bound churn on a moving base.
            tries = {}
            while True:
                waiting = sorted((i for i in records(self.entries)
                                  if i["state"] == "pending" and tries.get(i["key"], 0) < 2),
                                 key=lambda i: i["queued"])
                if not waiting:
                    break
                _, options = self.base()
                batch = waiting[:options["batch"]]
                for item in batch:
                    tries[item["key"]] = tries.get(item["key"], 0) + 1
                self.batch(batch)
            return self.status()

    def status(self):
        return dict(entries=records(self.entries), receipts=records(self.receipts))


def child_cpu(start):
    end = os.times()
    return end.children_user + end.children_system - start.children_user - start.children_system


def hosted(repo, receipt):
    from datetime import datetime
    def seconds(a, b):
        def instant(stamp):
            return datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        return (instant(b) - instant(a)).total_seconds() if a and b else None

    workflow = land.api(repo, "actions/runs/" + str(receipt["run"]))
    if (workflow["head_sha"] != receipt["candidate"] or workflow["run_attempt"] != receipt["attempt"]
            or workflow["repository"]["full_name"].lower() != repo.lower()):
        raise ValueError("hosted run changed")
    sample = workflow
    if receipt.get("job"):
        sample = land.api(repo, "actions/jobs/" + str(receipt["job"]))
        if (sample["head_sha"] != receipt["candidate"] or sample["run_id"] != receipt["run"]
                or sample["run_attempt"] != receipt["attempt"]):
            raise ValueError("hosted job is from a different commit, run or attempt")
        receipt["jobName"] = sample["name"]
    result = sample["conclusion"]
    started = sample["started_at"] if "jobName" in receipt else sample["run_started_at"]
    completed = sample["completed_at"] if "jobName" in receipt else sample["updated_at"]
    receipt.update(hosted=result, agrees=None,
                   queueSeconds=seconds(sample["created_at"], started),
                   hostedSeconds=seconds(started, completed) if result else None)
    if result in ("success", "failure") and receipt.get("exit") not in (None, 2):
        receipt["agrees"] = (result == "success") == (receipt["exit"] == 0)
    return workflow


def shadow(queue, number, run_id, validator, job=None):
    repo, branch = queue.repo, queue.branch
    state = json.loads(land.run("sh", land.HERE / "state", repo, branch))
    pr = next((p for p in state["prs"] if p["number"] == number), None)
    if not pr or pr["state"] != "OPEN" or "hold" in pr["labels"] or pr["isDraft"]:
        raise ValueError("no eligible ready PR")
    base = land.fetch(branch)
    if state["base"]["oid"] != base:
        raise ValueError("base moved, sample again")
    run = land.api(repo, "actions/runs/" + str(run_id))
    sha = run["head_sha"]
    if run["event"] == "merge_group":
        prefix = f"gh-readonly-queue/{branch}/pr-{number}-"
        if not pr["mergeQueueEntry"] or not run["head_branch"].startswith(prefix):
            raise ValueError("wrong merge group")
        if land.fetch(run["head_branch"]) != sha or not land.contains(sha, base):
            raise ValueError("superseded merge group")
    elif (run["event"] != "pull_request" or sha != pr["headRefOid"]
          or land.fetch(pr["headRefName"]) != sha):
        raise ValueError("wrong pull request run")
    # Only the read-only experiment accepts an operator's external validator.
    path = Path(validator)
    script = (path.read_bytes() if path.is_absolute()
              else subprocess.check_output(["git", "show", base + ":" + validator]))
    receipt = dict(version=1, repository=repo, branch=branch, base=base, candidate=sha,
                   pr=number, head=pr["headRefOid"], run=run_id, attempt=run["run_attempt"], job=job,
                   validator=validator, scriptDigest=hashlib.sha256(script).hexdigest())
    hosted(repo, receipt)
    folder = queue.root / "shadow"
    folder.mkdir(parents=True, exist_ok=True)
    name = str(time.time_ns())
    log = folder / (name + ".log")
    start, cpu = time.time(), os.times()
    code = validate(base, sha, script, log)
    receipt.update(started=start, exit=code, durationSeconds=time.time() - start,
                   log=str(log), cpuSeconds=child_cpu(cpu), shadow=True)
    path = folder / (name + ".json")
    save(path, receipt)
    hosted(repo, receipt)
    save(path, receipt)
    return receipt


def main():
    action = sys.argv[1]
    parser = argparse.ArgumentParser(prog="local-" + action)
    parser.add_argument("repo")
    parser.add_argument("branch")
    if action == "enqueue":
        parser.add_argument("pr", type=int)
        parser.add_argument("head")
        parser.add_argument("session")
    if action == "integrate":
        parser.add_argument("--job", type=int)
        group = parser.add_mutually_exclusive_group()
        group.add_argument("--check", action="store_true")
        group.add_argument("--shadow", nargs=3, metavar=("PR", "RUN", "VALIDATOR"))
    if action == "status":
        parser.add_argument("--compare", action="store_true")
    args = parser.parse_args(sys.argv[2:])
    if getattr(args, "job", None) is not None and (not args.shadow or args.job < 1):
        parser.error("--job requires --shadow and a positive job ID")
    land.remote(args.repo)
    queue = Queue(args.repo, args.branch)
    if getattr(args, "shadow", None):
        pr, run, validator = args.shadow
        result = shadow(queue, int(pr), int(run), validator, args.job)
    elif getattr(args, "compare", False):
        result = []
        for path in sorted((queue.root / "shadow").glob("*.json")):
            receipt = json.loads(path.read_text())
            if not receipt["hosted"]:
                hosted(args.repo, receipt)
                save(path, receipt)
            result.append(receipt)
    elif action == "enqueue":
        if not re.fullmatch("[0-9a-f]{40}", args.head):
            parser.error("expected full head SHA")
        result = queue.enqueue(args.pr, args.head, args.session)
    elif action == "status":
        queue.base()
        result = queue.status()
    elif action == "integrate":
        queue.base()
        land.setup(args.repo, args.branch)
        result = {"ready": True} if args.check else queue.integrate()
    else:
        parser.error("unknown command")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as problem:
        sys.exit("local integration: " + str(problem))
