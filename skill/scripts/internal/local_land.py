"""Git and GitHub boundaries for the optional local integrator."""
import json
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import quote

HERE = Path(__file__).resolve().parent


class Refused(ValueError):
    """An ineligible change. Other entries can still run."""


def run(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def git(*args, **kwargs):
    return run("git", *args, **kwargs)


def fetch(branch):
    ref = "refs/heads/" + branch
    git("check-ref-format", ref)
    git("fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin",
        ref + ":refs/remotes/origin/" + branch)
    return git("rev-parse", "refs/remotes/origin/" + branch)


def settings_at(base):
    if not git("ls-tree", base, "--", "AGENTS.md"):
        return {}
    return parse_settings(git("show", base + ":AGENTS.md"))


def parse_settings(text):
    settings = {}
    active = False
    fence = None
    for line in text.splitlines():
        if fence:
            if re.fullmatch(r" {0,3}" + fence + r"+\s*", line):
                fence = None
            continue
        opening = re.match(r" {0,3}(`{3,}|~{3,})", line)
        if opening:
            fence = opening[1]
            continue
        if line.startswith("#"):
            active = line.strip() == "## Avoozl settings"
        if not active:
            continue
        match = re.fullmatch(
            r" {0,3}-\s+(`?)(INTEGRATION_MODE|LOCAL_VALIDATE|LOCAL_BATCH_MAX|REVIEW_MODE)"
            r"\1\s*:\s*(.*?)\s*", line
        )
        if match:
            _, key, value = match.groups()
            if key in settings:
                raise ValueError("duplicate setting " + key)
            if value.startswith("`") and value.endswith("`"):
                value = value[1:-1]
            settings[key] = value
    if settings.get("REVIEW_MODE", "required") not in ("required", "waived"):
        raise ValueError("unknown REVIEW_MODE " + settings["REVIEW_MODE"])
    return settings


def policy(base):
    settings = settings_at(base)
    mode = settings.get("INTEGRATION_MODE", "github")
    if mode not in ("local", "github"):
        raise ValueError("unknown INTEGRATION_MODE " + mode)
    if mode == "github":
        return {}
    path = settings.get("LOCAL_VALIDATE", "")
    if not re.fullmatch(r"[\w./-]+", path) or path.startswith("/") or ".." in path.split("/"):
        raise ValueError("LOCAL_VALIDATE must name an executable in the base tree")
    if not git("ls-tree", base, "--", path).startswith("100755 blob"):
        raise ValueError("LOCAL_VALIDATE is missing or not executable on trunk")
    size = int(settings.get("LOCAL_BATCH_MAX", "1"))
    if size < 1:
        raise ValueError("LOCAL_BATCH_MAX must be positive")
    return {"validator": path, "batch": size,
            "review_mode": settings.get("REVIEW_MODE", "required")}


def remote(repo):
    for flags in ([], ["--push"]):
        urls = git("remote", "get-url", "--all", *flags, "origin").splitlines()
        if len(urls) != 1 or not re.fullmatch(
            r"(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)"
            + re.escape(repo) + r"(?:\.git)?", urls[0], re.I
        ):
            raise ValueError("origin must fetch and push the named GitHub repository")


def api(repo, path):
    return json.loads(run("gh", "api", ("repos/" + repo + "/" + path).rstrip("/")))


def setup(repo, branch):
    if not api(repo, "")["permissions"]["push"]:
        raise ValueError("the GitHub identity lacks push access")
    rules = api(repo, "rules/branches/" + quote(branch, safe=""))
    blocking = {"merge_queue", "pull_request", "required_status_checks",
                "required_workflows", "workflows", "update"}
    conflicts = sorted({r["type"] for r in rules} & blocking)
    if conflicts:
        raise ValueError("owner decision required for branch rules: " + ", ".join(conflicts))
    git("push", "--dry-run", "origin", "refs/remotes/origin/" + branch + ":refs/heads/" + branch)


def pull(repo, number):
    fields = "number,state,headRefName,headRefOid,baseRefName,isCrossRepository,labels,title,autoMergeRequest,reviewDecision"
    return json.loads(run("gh", "pr", "view", str(number), "--repo", repo, "--json", fields))


def inspect(repo, branch, number, head, review_mode):
    pr = pull(repo, number)
    if (pr["state"] != "OPEN" or pr["baseRefName"] != branch or pr["isCrossRepository"]
            or pr["headRefOid"] != head or pr["autoMergeRequest"]
            or pr["reviewDecision"] in ("CHANGES_REQUESTED", "REVIEW_REQUIRED")
            or any(label["name"] == "hold" for label in pr["labels"])):
        raise Refused("closed, moved, held, auto-merging or missing required review")
    source = pr["headRefName"]
    if source == branch or not re.fullmatch(r"(phase|fix)/[^/]+/[^/]+", source):
        raise Refused("expected an Avoozl phase or fix branch")
    review_id = evidence = None
    if review_mode != "waived":
        statuses = api(repo, "commits/" + head + "/status?per_page=100")["statuses"]
        review = next((s for s in statuses if s["context"] == "review"), None)
        if not review or review["state"] != "success":
            raise Refused("no passing review for " + head)
        review_id, evidence = review["id"], review.get("target_url")
    kind, spec, phase = source.split("/")
    return dict(pr=number, source=source, head=head, title=pr["title"],
                spec=spec if kind == "phase" else None, phase=phase if kind == "phase" else None,
                review=review_id, evidence=evidence, review_mode=review_mode)


def check(repo, branch, item, review_mode):
    # Entries from before REVIEW_MODE always required a passing status.
    if item.get("review_mode", "required") != review_mode:
        raise Refused("review policy changed since enqueue")
    fresh = inspect(repo, branch, item["pr"], item["head"], review_mode)
    if any(item[key] != fresh[key] for key in fresh if key != "review_mode"):
        raise Refused("source, title or review changed since enqueue")


def phase_graph(ref, spec, folders):
    paths = git("ls-tree", "-r", "--name-only", ref, "--", *folders).splitlines()
    matches = [p for p in paths if Path(p).name == spec + ".md"]
    if len(matches) != 1:
        raise Refused("missing or ambiguous spec " + spec)
    try:
        graph = run("sh", HERE / "graph", matches[0], ref)
    except subprocess.CalledProcessError as error:
        raise Refused("invalid spec: " + error.output) from error
    return matches[0], json.loads(graph.split("```json\n")[1].split("```")[0])


def verify_phase(parent, commit, item):
    path, before = phase_graph(parent, item["spec"], ["specs/todo"])
    # A clean merge can tick acceptance criteria the worker never saw.
    if git("diff", "--name-only", "--merge-base", item["head"], parent, "--", path):
        raise Refused("spec changed on trunk; incorporate its revisions and verify the new head")
    phase = next((p["id"] for p in before["phases"] if p["open"]), None)
    if phase != item["phase"]:
        raise Refused("claim is no longer the next phase")
    done = git("ls-tree", "-r", "--name-only", parent, "--", "specs/done").splitlines()
    for task in before["tasks"]:
        if task["phase"] == phase:
            for dep in task.get("depends_on_specs", []):
                if not any(Path(p).stem == dep for p in done):
                    raise Refused("waiting on spec " + dep)
    _, after = phase_graph(commit, item["spec"], ["specs/todo", "specs/done"])
    if not any(p["id"] == phase and not p["open"] for p in after["phases"]):
        raise Refused("candidate leaves the phase open")


def squash(parent, item):
    if fetch(item["source"]) != item["head"]:
        raise Refused("remote source moved")
    try:
        tree = git("merge-tree", "--write-tree", parent, item["head"])
    except subprocess.CalledProcessError as exc:
        if exc.returncode == 1:
            raise Refused("merge conflict: " + exc.output) from exc
        raise
    if tree == git("rev-parse", parent + "^{tree}"):
        raise Refused("no changes remain on this base")
    subject = item["title"].splitlines()[0] + " (#" + str(item["pr"]) + ")"
    commit = git("commit-tree", tree, "-p", parent, "-m", subject,
                 "-m", "Avoozl-source: " + item["head"])
    if item["spec"]:
        verify_phase(parent, commit, item)
    return commit


def contains(base, candidate):
    result = subprocess.run(["git", "merge-base", "--is-ancestor", candidate, base])
    if result.returncode not in (0, 1):
        raise ValueError("cannot verify candidate ancestry")
    return result.returncode == 0


def push(branch, base, candidate):
    if not contains(candidate, base):
        raise ValueError("candidate does not descend from base")
    if fetch(branch) != base:
        return False
    try:
        git("push", "origin", candidate + ":refs/heads/" + branch)
    except subprocess.CalledProcessError:
        # A disconnected client may have missed a successful update.
        tip = fetch(branch)
        if tip == base:
            raise
        return contains(tip, candidate)
    return contains(fetch(branch), candidate)


def reconcile(repo, item, commit):
    pr = pull(repo, item["pr"])
    if pr["state"] != "OPEN":
        return
    if (pr["headRefOid"] != item["head"] or pr["headRefName"] != item["source"]
            or pr["baseRefName"] != item["branch"] or pr["isCrossRepository"]):
        raise Refused("PR changed after landing, preserve the new work")
    if any(label["name"] == "hold" for label in pr["labels"]):
        raise Refused("held after landing")
    with tempfile.TemporaryDirectory() as folder:
        note = Path(folder) / "landed.md"
        note.write_text(f"Validated and landed {item['head']} as "
                        f"[{commit[:10]}](https://github.com/{repo}/commit/{commit}).\n")
        run("sh", HERE / "post", repo, "pr-close", str(item["pr"]), note)
