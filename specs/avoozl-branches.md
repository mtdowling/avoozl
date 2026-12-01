---
repo: avoozl
category: Planning
---

# Working branches, spec issues and assignment

## Requirements

### Introduction

This spec covers where a spec's work lives: links to its GitHub items,
working branches and forks, the one spec issue per spec, and the privacy
rule for public writes. The spec issue's assignee decides which runner
works on a spec. Landing is in [avoozl-delivery](avoozl-delivery.md).

#### Requirement 92: Links to related GitHub items

1. Avoozl SHALL build one link set per spec and one per task, only from
   records it already stores: the spec issue (Requirement 102), the spec
   working branch, the task branch and worktree, the task pull request and
   its check state from landing (Requirement 87), and the landed commit
   from delivery records.
2. Building, showing, filtering or refreshing link sets SHALL make no GitHub
   call.
3. Link targets SHALL be built from validated repository names, numbers,
   ref names and SHAs only, never from a URL read from issue or comment
   content. A missing record SHALL show as missing. Check state SHALL show
   its age, and state from a head that is not current SHALL NOT show as
   current.
4. The spec details panel SHALL have a **Links** box: the spec issue, the
   working branch, and open pull requests with a check dot each.
5. The task drawer SHALL have a **Links** tab: branch, pull request, checks,
   landed commit and issue.
6. Each In flight row SHALL show small chips: `PR #N` with a check dot, and
   the branch.
9. Every link to GitHub SHALL open in a new tab with `target="_blank"` and
   `rel="noopener noreferrer"`.
10. Public text SHALL follow the privacy rule (Requirements 102.16-102.18):
    no host names, usernames, local paths or private spec references. A
    worktree path SHALL show only in the local app, never in a GitHub write.

#### Requirement 102: Working branches and spec issues

Design §4.32.

1. Git SHALL hold design, approvals, ticks and implementation; the spec
   issue SHALL hold ownership (its assignee) and discussion; SQLite SHALL
   cache local execution. There SHALL be one issue per published spec and
   one for its epic, never one per task.
2. The tick SHALL publish the spec issue in its home repository for each
   approval this workspace adopts or makes (workflow v1 rule 8.1);
   `avoozl spec publish` SHALL stay the retry. An issue the
   workspace already holds for the spec or epic SHALL be reused.
3. A successor SHALL start once its prerequisite's tick reaches the base
   branch. Checkbox marks SHALL stay outside the approved revision hash. A
   revision that leaves out an approved task SHALL delete that task and its
   edges when nothing touched it (no delivery, claim branch, lease, tick or
   landed work), and SHALL be refused naming that work otherwise. A task
   another spec now lists with the same key and title SHALL move there
   instead, keeping its state and history under that spec's ID, with its
   old ID as an alias. A spec folder new on the specs branch SHALL be read
   on the next tick, so a split needs no rebuild.
4. Every reference to work SHALL identify the source repository, branch
   and exact commit separately from the target repository and base.
   Sandboxed agents SHALL receive no push credentials.
5. Fork heads SHALL land without copying branches upstream. Discovery SHALL
   use the pull request's head repository, ref and SHA. Fetches SHALL use
   registered repositories, verify the source and target relationship and
   the exact commit, and never turn issue prose into clone URLs, commands
   or local paths.
6. Source push rights SHALL be separate from target merge rights. An
   authorized maintainer MAY merge while Avoozl observes. Reviews, required
   checks and fork CI permissions SHALL remain the target repository's
   rules.
7. The privacy scan SHALL run before every public GitHub write and every
   push, including commit messages and ref names.
8. Landing SHALL use a guarded fast-forward from the recorded base or a
   head-guarded pull request merge, never a force push.
10. Rebuild SHALL read the spec folders, approvals, ticks and landing
    commits from git.
11. Reads of spec issues SHALL use conditional requests, so an unchanged
    issue costs no full read.
16. No public Avoozl write on GitHub SHALL expose internal information. This
    covers spec and epic issue bodies, comments, pull request bodies and
    check summaries. Internal information is host, server and machine
    names, usernames, local and home paths, internal URLs and hostnames, IP
    addresses, crew, instance and session IDs, gateway ports and session
    keys.
17. A machine named in records SHALL be named only by its public alias
    (`machine.alias` in machine config). When it is unset, Avoozl SHALL
    generate a neutral two-word name once and store it, never deriving it
    from the hostname or username.
18. The privacy scan (the always-on content-rule set `builtin:privacy`)
    SHALL refuse, before the write: hostname and IP literals; internal
    domains, including a private, machine-local list the owner keeps in
    `privacy.internalDomains`; home paths; and this machine's own hostname
    and username. A hit SHALL name the rule and line, never the text. In a
    pushed diff's added lines only this machine's own names and the private
    domain list SHALL apply.
19. No spec issue SHALL be made for a spec whose tasks are all done, at
    approval or later (workflow v1 rule 8.1).
20. A spec issue's body SHALL link the spec on the specs branch and count
    its open tasks, manual tasks included, and the tick SHALL keep both
    current, keeping the `<!-- avoozl-spec:NAME -->` line (rule 8.5). A
    reused input issue SHALL keep its author's body.
21. A task pull request in the spec issue's repository SHALL say
    `Part of #N`, and the one that lands the spec's last open task SHALL say
    `Closes #N` (rule 8.6). A labeled issue's pull request SHALL also keep
    `Closes` for its own issue. A spec issue in another repository SHALL NOT
    be named.
22. WHEN every task of a spec is done and its spec issue is still open THEN
    the tick SHALL close it as completed (rule 8.7).

#### Requirement 116: The spec issue's assignee says who works on a spec

Design §4.44.

1. The shared record SHALL be per spec, not per task: a spec has one driver,
   and the driver's own Avoozl knows the tasks it runs. The spec issue's one
   assignee SHALL be the person who drives it. A person sets it on GitHub;
   Avoozl SHALL NOT write it.
2. This workspace SHALL run a spec only when its spec issue, and the spec
   issue of every parent spec that links it, is assigned to this runner's
   own login and to no one else. A spec issue with no assignee, another
   login, or two or more assignees SHALL hold the spec, with the reason
   naming the assignees.
5. An approved spec in a repository with a GitHub name and no spec issue
   SHALL wait, with the reason "spec issue not published yet", until the
   tick publishes its issue (Requirement 102.2). A repository with no GitHub
   name is local-only, and its approved specs SHALL run on this workspace.
6. The ready rule SHALL read R11.5's per-pass cache (avoozl-github).

## Design

#### 4.27 Links to related GitHub items

Discussion and full browsing stay on GitHub. `scm-links.ts` is a pure read
model over rows the tick and landing already write; it takes no GitHub
client.

| Link | Stored source |
| --- | --- |
| Spec issue | Spec publication |
| Spec working branch | The base a task was prepared from |
| Task branch and worktree | Worktree preparation |
| Task pull request and check state | The landing queue |
| Landed commit | Delivery records |
| Issues a spec or task came from | Labeled issues |

A SHA in a URL is the 40-character form. A missing record shows as "none".
Check state carries the head SHA it was read for and its read time; when
that head is not the task's current commit it shows as stale.

| Surface | Links |
| --- | --- |
| Spec panel (`PlansView.tsx`) | Spec issue, working branch, open pull requests with a check dot each, issues it came from |
| Task drawer, Links tab (`TaskScmLinks.tsx`) | Branch, pull request, checks, landed commit, issue |
| In flight rows and claims | `PR #N` chip with a check dot; branch chip |

A worktree path shows as text, never as a link.

#### 4.32 Branches and spec issues

Tasks stay in the spec; the issue holds only ownership and discussion.
Claims and leases follow [Workflow §15](../docs/github-workflow.md#15-claims).

##### 4.32.1 Progress and completion are different things

| State | Meaning | May release |
| --- | --- | --- |
| Claimed | A claim branch `avoozl/<spec>/<task>` exists on origin | Nothing |
| Verified | The task passed its checks at an exact commit | Nothing yet |
| Landed | Its tick reached the spec's base branch (§4.41) | The tasks that wait on it |

Marks are left out of the hash by `withoutMarks`
(`src/app/specs/spec-plans.ts`). A tick on any branch other than the base
does not complete the task. A group's box follows its children.

##### 4.32.2 The tick identifies work

A landing commit carries no trailer. The tick on the base branch names the
task a landing completed and completes it.

##### 4.32.3 Bases and references

A spec's base is the branch on origin named exactly as its spec folder,
when it exists, for that spec and every spec it links; the outermost one
wins. Otherwise it is the repository's base branch
(`specs/integration-base.ts`). Avoozl creates and merges no integration
branch. Before a claim on one, the default branch is merged in when it
moved, with GitHub's merge call; a conflict changes nothing and holds every
claim on that branch in one Needs you item. When a branch
`avoozl/<spec>/work` exists in the checkout, a task starts from it and the
base is merged back into it after a portion lands (`spec-base.ts`).

References are `QualifiedRef` (`push-head.ts`); a branch name alone is
never an identity. Where the plan is private, code goes to the code
repository and the spec and its ticks stay in the planning repository.
Workers run in isolated task worktrees and never push; Avoozl makes every
push (`withoutPushCredentials` in `git.ts`). A portion names an exact
commit and its tasks, never "the current head". Only a commit that passed
its checks enters the landing queue (`verifiedEvidence`).

##### 4.32.3a Forks are ordinary source locations

A person may push work to their fork. Avoozl opens or observes a pull
request against the registered upstream (`landing-pulls.ts`).

- **Registration.** Only trusted repository setup registers `sources`: the
  repository identity and where to fetch it. A pull request may name a
  registered repository; it cannot add a fetch URL, local path or command.
  `verifyRelationship` checks the source against the target before a
  fetch.
- **Permissions** (`landingRights`). Avoozl updates a pull request's source
  branch only when its own login may write there, and never pushes to a
  fork's maintainer-only branch. Without merge rights it keeps the portion
  queued. It relaxes no upstream review, check, fork workflow approval or
  secret restriction.
- **Issue home.** A fork does not move the spec issue from its home.

##### 4.32.4 Public writes carry no internal information

Requirement 102.16 to 102.18. The scan lives in `content/privacy.ts` and
covers every GitHub write, commit message, ref name and pushed range. A
false hit uses the allow-once path.

- **Text scope** (GitHub writes, commit messages, ref names): internal
  domains are `*.corp`, `*.internal`, `*.local` and `*.lan` plus the list
  in machine config; home paths are `/Users/<name>`, `/home/<name>`,
  `C:\Users\<name>` and `~/`. The hostname and username are read at scan
  time.
- **Code scope** (a pushed diff's added lines) is narrower because code and
  fixtures legitimately name `127.0.0.1` or a made-up home path.
- Public branches and commit messages use opaque identifiers. The private
  domain list never enters a repository.

##### 4.32.5 Landing

- **Content rule in process.** Before every landing push, the outgoing
  range, added lines, commit messages and ref names are checked in
  process (`privacyScan`, `enforceDiff`), not by a shell hook. A hit fails
  the candidate like a check, so nothing is pushed.
- **Hold the lock briefly.** `withWorkLock` kind `integration` is held for
  the ref move and push.
- **`direct` and union paths.** Per
  [R87.2](avoozl-delivery.md#requirement-87-avoozl-lands-the-work)
  (`merge-batch.ts`); the landing worktree ticks each member's task in its
  merge commit.
- **`pr`.** A portion is one pull request at that exact commit, with its
  tasks ticked in a commit on top (`tickedHead`), so the checks run on the
  tick. Its head needs its own passing required checks and standing
  approval. Each portion lands alone. If the repository dismisses stale
  approvals, an update after approval means a new review, not a merge.
- **Guarded.** `guardedFastForward` and `headGuardedMerge` live in
  `src/app/landing/guarded-push.ts`.

##### 4.32.6 Specs and review

| Role | Recorded | Used for |
| --- | --- | --- |
| Owner | The only assignee of the spec's issue | Runs the spec's tasks (§4.44) |
| Spec approver | The approval commit and its evidence | The design review (§4.42) |
| Code reviewers | CODEOWNERS and the repository's rules | Approving the spec's pull requests |

- Before a `pr` landing merges, Avoozl reads the repository's review rule
  (`branchReviewRule`, `src/app/github/github-branch-rules.ts`) and counts
  each reviewer's newest standing approval on the exact head.
- Avoozl adds no review rule of its own. Where a rule requires approval,
  GitHub will not let the author approve, so the pull request needs a
  second person.

##### 4.32.7 One owner per spec

See §4.44.

##### 4.32.8 Refresh git and GitHub independently

| Cached | Invalidated by |
| --- | --- |
| Spec text | The specs branch head and the plan's hash |
| The spec issue's assignees | Conditional requests (`src/app/github/github.ts`) |
| Claim branches | Each pass's matching-refs read |
| Pull request reviews, checks and merge results | Their own reads, independent of branch commits |

Ownership, approval and CI change without a commit, so a branch change is
never the only refresh signal.

##### 4.32.9 A new owner

A person newly assigned to a spec issue gets the spec and its ticks from
git, its claims from the claim branches, and open pull requests from
GitHub (`avoozl rebuild`). Attempt logs, transcripts and queue order stay
on the machine that made them.

##### 4.32.12 Repository layouts

The same loop supports code and plans together, and public code with
private plans on their own specs branch (§4.45). Repository layout
determines visibility; a fork's location never chooses a different loop.

#### 4.44 The spec issue's assignee says who works on a spec

The rule is [Workflow §8.3](../docs/github-workflow.md#8-spec-issues-and-assignment),
in `spec-assignee.ts`. Avoozl's own choices:

| Spec issue assignees | Here |
| --- | --- |
| None | Not run: "its spec issue has no assignee" |
| Another login, or two or more | Not run: "its spec issue is assigned to LOGINS" |
| Local-only spec | Runs here |

When publishing the issue, Avoozl initializes its assignees from the
approving pull request when available. Reassigning hands a spec off, and
unassigning holds new work.

`readSpecAssignees` does the per-pass read; every write goes through the
write pacer (`github-pacer.ts`). Publication is `publishApproved` in
`spec-publication.ts`, retried by `avoozl spec publish` (`spec.publish`);
publishing again writes nothing. A GitHub-backed spec waits for
publication on every runner.

## Tasks

### Phase 56: Working branches and spec issues

Requirement 102, design §4.32.

- [x] `56.1` Task outcomes, legacy values and branch-progress semantics [R102.3] (§4.32)
  - Define the task-definition digest and latest valid outcome reducer; done/skipped/landed complete, refused/reopened/unverified/stale hold. Carry forward unchanged evidence only on new approval.
  - Accept route: github and merged-pr without rewriting approved files. Only verified in-spec dependencies may advance; cross-spec dependencies wait for accepted outcomes. Tests cover every outcome and unchanged source hashes.
- [x] `56.2` Publish spec issues, after 56.1 [R102.1, R102.2] (§4.32)
  - Approval alone makes no GitHub write. Keep epic links and existing issue ownership. Spec, epic and sub-issues carry crew:avoozl in their create call.
- [x] `56.6` Independent refresh and held reconstruction [R102.7, R102.10, R102.11] (§4.32)
  - Unchanged definitions are not reparsed; reassignment is observed with no branch commit. Unknown spend is never zero. Tests cover a lost database and an unavailable fork.
- [x] `42.1` PR portions from target repositories or forks, after 41.3 [R102.6] (§4.32)
  - Open or reuse the PR from an exact verified source head. Update only the queue head and writable source. Record actual approvers and merger. No protected-review trains.
- [x] `42.6` The tick lands `pr` portions through the landing queue
  - A verified task in a repository with landing `pr` is pushed to its task branch (`pushHead`, never forced) and queued as one portion. Each tick runs `landNext` with `pullSteps` per base. Landed marks the task integrated at the merge commit; failed checks send the task back to its chat; a conflict uses `sendConflictBack`. `direct` and `off` keep today's path. Fake GitHub and git test; no live write.
- [x] `41.9` The tick lands `direct` portions through the landing queue, after 41.3, 42.6
  - A verified task in a repository with landing `direct` is queued as one portion. Each tick runs `landNext` with `directSteps` per base: checks on the merged candidate, then a guarded fast-forward push, never forced. Landed marks the task integrated at the candidate, fast-forwards the local base and removes the task worktree and branch; failed checks go back to the chat. Real git test with a bare remote; no live write.
- [x] `avoozl-p50` P50 Proof: a three-task chain survives a gateway restart unattended, after 40.1, 40.2, 40.3, 40.4, 40.5, 40.6, 40.7, 41.1, 41.2, 41.3, 41.5, 41.9
  - Expected: (1) each task lands in order with its checks recorded; (2) trust is set again, task 2 goes on in the same worktree, no second chat unless Kiro Crew says it is gone; (3) the tick push goes through Kiro Crew's push policy; worktrees removed after landing.
  - Setup: an isolated Kiro Crew home, a scratch repository with a bare remote, a three-task chain, landing `direct`.
  - Action: (1) start the chain and leave it; (2) restart the gateway while task 2 works; (3) let the tick push the base.
  - Failure means: the loop still needs a person, or the push policy blocks the tick.
  - Next decision: if the policy blocks the tick, land with `pr` only until Kiro Crew allows it.
- [x] `avoozl-p52` P52 Proof: ten tasks land through pull requests on a repository with a required check
  - Expected: ten pull requests merge one at a time after the check passes on each head; the moved base is merged in and checked again; the failed task goes back to its chat; no force push; setup run again changes nothing.
  - Setup: a scratch GitHub repository set up by `avoozl setup` with one required check.
  - Action: release ten tasks; move the base during one; make one check fail.
  - Failure means: a merge on an unchecked head, a second ruleset rule, or a force push.
  - Next decision: keep `pr` as the default for repositories with required checks.
- [x] `42.4` Review Avoozl repository settings against owner policy (**MANUAL**)
  - Owner-only: preview and report the current landing/check policy. Preserve the owner's disabled required-CI gate; do not restore three required checks automatically. Apply a real settings change only if explicitly authorized.
- [x] `56.11` Privacy enforcement for checkpoints and public metadata, after 56.2 [R102.7, R102.16, R102.17, R102.18] (§4.32)
  - Reuse existing content scanning in process before every outgoing push range and every externally visible intake/PR/status write, without raw logs, commands, paths or private identifiers.
  - Tests insert made-up private names (hostname, username) into branch names, commit messages, PR bodies, check summaries, records and artifacts and expect refusal before the first write. Preserve useful opaque IDs and public commit/check references. Private-plan mappings and sensitive controls remain private; hidden HTML grants no secrecy.
- [x] `56.3` Qualified working heads, fork checkpoints and verified integration, after 56.2, 56.11, 40.5 [R102.4, R102.5, R102.6] (§4.32)
  - Accept trusted owner-published pre-PR refs. The driver creates one spec working branch per affected repository, integrates checked task refs serially, and keeps unfinished checkpoints separate. Content checks apply to all checkpoints; acceptance gates apply to verified integrations.
  - Tests cover recovery after database loss, fork deletion and rewrites, two identical branch names and absent upstream push access; sandboxed agents never receive push credentials.
- [x] `44.1` One link set per spec and task from stored records, after 40.4, 41.2, 42.6, 56.2, 56.3 [R92.1, R92.2, R92.3] (§4.27)
  - Tests cover each criterion, including intake and escalation issues. A counting-client test asserts the GitHub call count is unchanged with link sets on.
- [x] `44.4` PR and branch chips on In flight rows, after 44.1 [R92.6, R92.9] (§4.27)
  - Chips fit a 390 px row.
- [x] `44.3` Links box in the task details view and the Graph modal, after 44.1 [R92.5, R92.9, R92.10] (§4.27)
  - The Graph modal reuses the same view.
- [x] `44.2` Links box in the spec details panel, after 44.1 [R92.4, R92.9, R92.10] (§4.27)
  - Includes the Radar issues it came from; a private spec issue renders only locally.
- [x] `avoozl-p54` P54 Proof: links on real GitHub, after 44.1, 44.2, 44.3, 44.4 [R92, R102.5, R102.7] (§4.27)
  - Setup: isolated scratch workspace with two registered targets, one PR from a fork, one landed and one held task; no real workspace tick.
  - Action: open the spec details panel, a task's details and its Graph modal, and In flight at 390 and 1280 px, light and dark; follow each link; count GitHub calls before and after.
  - Expected: every link reaches the right GitHub item in a new tab; opening and refreshing the views adds zero calls. Private spec references, host names, usernames and paths never render on a public surface.
  - Also record: screenshots, exact source and target SHAs, call counts and owner screenshot approval. Live receipt under docs/evidence/; wait for owner approval before ticking.
  - Failure means: a wrong or stale link shown as current, a leaked private reference, an extra GitHub call or an unusable mobile layout.
  - Next decision: owner approves the screenshots, or names the link detail to change.
- [x] `avoozl-p67` P67 Proof: fork source and upstream permissions [R102.5, R102.6, R102.7] (§4.32) (**MANUAL**)
  - Setup: isolated scratch upstream and authorized fork, a contributor login without upstream push/merge rights and an authorized maintainer login, plus public and private scratch spec homes. Owner supplies needed accounts; use no real repository settings.
  - Action: register a pre-PR fork head, checkpoint there, then discover a fork PR head. Land from both. Move the base and require fresh checks and review before the maintainer merges. Try an unregistered source and a private-plan reference on every public surface.
  - Expected: fork work stays on its source branch. The maintainer merges the exact checked and approved head. Avoozl refuses an unregistered source and holds any write that exposes private planning information.
  - Record the source and target refs and commits, both logins' permissions, the PR head and merge SHA, the checks and reviews, and sanitized discovery records.
  - Write a live docs/evidence/ receipt; do not tick from tests or unavailable second-account behavior. Failure means a permission bypass, assumed upstream source branch, stale head or private disclosure.
  - Next decision: enable fork heads by default, or fix source resolution and permissions first.

### Phase 68: The spec issue's assignee says who works on a spec

Requirement 116, design §4.44.

- [x] `68.1` The spec issue's assignee drives, after 66.4 [R116.1, R116.2, R116.5, R116.6] (§4.44)
  - Tests cover each criterion of R116: `assignedTo`, `readSpecAssignees` and `assigneeHolds` in `spec-assignee.ts`, `src/app/specs/test/spec-assignee.test.ts`.
