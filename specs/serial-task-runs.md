---
repo: avoozl
category: Delivery
---

# Serial task runs

## Requirements

### Introduction

A runner can claim a ready task together with the serial tasks that follow
it, give the whole run to one worker, and land it as one pull request with
every tick. The run is fixed at claim time by list order alone, so it needs
no planner and no task facts.

### Requirement SR1: Run members

1. A run SHALL start at the ready leaf the runner picks under rule 13.
2. The next leaf SHALL join when it is the next sibling under the same parent, and that parent is a phase or an untagged group (§D1).
3. A group, a `(**MANUAL**)` leaf, a ticked leaf, a leaf with a claim branch, or a parent's end SHALL end the run before it.
4. Children of a `(**PARALLEL**)` group SHALL never share a run; a lane inside one SHALL be a run of its own leaves.
5. A labeled issue or labeled pull request task SHALL never be in a run.
6. A run SHALL hold at most `delivery.runTasks` members, default 8; `1` turns runs off.
7. `delivery.repositories.<id>.runTasks` SHALL override it for one repository.

### Requirement SR2: One claim

1. A run SHALL take one claim branch and one lease, named for its first member.
2. The lease commit SHALL record every member's ID, task text and done bullets (§D2).
3. Renewals, resumes and takeovers SHALL copy the member lines unchanged.
4. Rule 15.10 SHALL hold for every member, and a changed member SHALL stop the run's landing.
5. Before landing, a member ticked on the done branch outside the run, or holding its own claim branch, SHALL hold the run with one Needs you row (§D4).

### Requirement SR3: One worker

1. One worker session SHALL work the run; the stalled-worker guard `previousAttemptEnded` SHALL key on the run.
2. The brief SHALL list every member in order with its done bullets.
3. The worker SHALL finish each member as one commit that holds the member's tick, then report it with `avoozl runner report MEMBER done`.
4. The time box SHALL start again at each member's done report.
5. A `blocked` report on a member whose claim head is the previous member's commit SHALL shorten the run to the members before it, which then land (§D3).
6. Any other `blocked` report SHALL hold the whole run, as a task holds today.

### Requirement SR4: One review

1. One review SHALL read the run's whole diff after the last member's done report, with findings naming member IDs.
2. `changes-requested` SHALL send the whole run back to the same worker; no member SHALL split off (§D3).
3. `reviewRounds` SHALL count rounds of the run, not of each member.

### Requirement SR5: One pull request

1. The run SHALL land as one landing queue entry, by the repository's landing setting, under rules 16 and 17.
2. Checks SHALL run on the exact head that lands, which holds every member's tick.
3. The pull request title SHALL be `Land <first> to <last>: <spec title>`, with `landing.commitPrefix` in front when set.
4. The pull request body SHALL list each member's ID and title.
5. Under early review, the run SHALL have one pull request, and each member's done report SHALL be a checkpoint.
6. Feedback on the run's pull request, or on the spec issue naming any member's ID, SHALL go to the run's worker.

### Requirement SR6: The view

1. In flight SHALL show a run as one row naming its members and how many are done.
2. Each member's drawer SHALL link the run's pull request.

### Requirement SR7: Workflow v1 and its kit

1. Workflow v1 SHALL hold the run rules as a new section 23, Serial runs, and an Optional parts row.
2. Rule 15 SHALL require every runner to copy `Member:` lines, and a runner without serial runs SHALL NOT resume a claim whose lease has them.
3. No other rule SHALL change its number.
4. Every new rule SHALL have a kit case or a Kit coverage row.

### Requirement SR8: Proof

1. A manual proof on a scratch repository SHALL show SR1, SR3.5, SR4.2 and SR5, with a receipt under `docs/evidence/`.

## Design

### D1. Run rule

The rule reads only the task tree `taskTree` builds and the waits `waitsOf`
returns (`src/app/specs/order.ts`). In this list a claim of `p-1` takes the
run `p-1`, `p-2`, `p-3`:

```markdown
### Phase 1: Parser

- [ ] `p-1` Read the token table
  - Each row defines one token kind
- [ ] `p-2` Report unknown tokens
  - Each unknown token has a line and column
- [ ] `p-3` Name the token file in each report
  - Each report names its file
- [ ] `p-4` Write reports (**PARALLEL**)
  - [ ] `p-5` Write a text report
    - Each unknown token is on its own line
  - [ ] `p-6` Write a JSON report
    - Each unknown token is an object
```

`p-4` is a group, so it ends the run. `p-5` and `p-6` each run alone.

Each later member waits only on the member above it, so a run never holds a
task that some other open task waits on first. Same files is not part of the
rule. A task names no files
Avoozl can trust, and guessing from titles would make the run depend on
wording. The spec's author already puts related serial work in one group or
phase; a new group or phase ends a run.

Runs never cross a phase. A phase is where an author asks for the work above
to be whole first, which is also where a reviewer reads best.

### D2. Lease

The lease keeps the format of rule 15 for the first member and adds one
block per later member:

```text
Lease parser/p-1 generation 1

Start: 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567
Task: Read the token table
Done: Each row defines one token kind
Member: p-2
Task: Report unknown tokens
Done: Each unknown token has a line and column
Member: p-3
Task: Name the token file in each report
Done: Each report names its file
```

`leaseMessage` writes the blocks and `parseLease` returns the member list.
Other runners need no lease read to avoid a member: each later member waits
on the one above it (rule 3.1), and that one stays open until the run lands
with every tick.

A shortened run (SR3.5) is a lease renewal whose message drops the trailing
member blocks, so the lease ref still moves as a fast-forward.

### D3. Splitting a run

A review never splits a run. Members are serial, so a later member's commit
builds on the one a reviewer rejects, and landing the rest would need a
rebase, a force push or revert commits. The worker fixes the run on the same
branch instead.

A blocked member splits cleanly only when it has no commit yet. The claim
head is then the previous member's commit, which already holds every tick
before it, so that head lands with no rewrite. The blocked member becomes
ready again once the run lands.

### D4. A person's tick mid-run

A person can tick a later member on the done branch while the run works
(rule 18.1). That member's next sibling is then ready to another runner.
The holder finds this when it merges the base in (rule 16.1) and holds the
run, because landing would tick work twice or race the other claim.

## Tasks

Tasks run in list order, and each phase waits for the one above it. Tests
use isolated temporary workspaces, real git with a bare remote, and a fake
GitHub API. Task IDs start with `str-`.

### Phase 1: Workflow rules

- [x] `str-1.1` Write serial runs into Workflow v1 [SR7.1, SR7.2, SR7.3] (§D2)
  - `docs/github-workflow.md` section 23 states SR1 to SR5 in RFC 2119 words, and Optional parts has a Serial runs row
  - Rule 15 gains SR7.2 as rule 15.11, and no other rule changes its number
  - `docs/glossary.md` defines serial run and run member

### Phase 2: Claiming a run

- [ ] `str-2.1` Pick run members and the `runTasks` setting [SR1] (§D1)
  - A test per SR1 criterion runs on a tree like §D1's
  - The schema, `DELIVERY_LIMITS` and `DELIVERY_REPOSITORY_KEYS` in `src/app/delivery/delivery.ts` hold `runTasks` from 1 to 20
  - **Settings › Autopilot › Run limits** edits `runTasks`
- [x] `str-2.2` Claim a run with one lease [SR2.1, SR2.2, SR2.3] (§D2)
  - `claimFirst` in `src/app/workers/claims.ts` writes the §D2 message, and `renewLeases` and `resumeClaim` keep its member lines
  - `avoozl rebuild` restores the run from the lease

### Phase 3: Working and reviewing a run

- [ ] `str-3.1` Brief and report each member [SR3] (§D3)
  - `leafBrief` lists the members, and each member's report checks its commit holds its tick
  - Tests cover a time box restart, a shortened run and a held run
- [ ] `str-3.2` Review the run as one [SR4] (§D3)
  - A test sends a `changes-requested` run back whole and counts one round

### Phase 4: Landing a run

- [ ] `str-4.1` Land a run as one pull request [SR2.4, SR2.5, SR5] (§D4)
  - `landingTitle` in `src/app/landing/landing-pulls.ts` returns the SR5.3 title, and the body lists the members
  - Tests cover a changed member, a mid-run tick, early review and feedback naming a later member
- [ ] `str-4.2` Show a run in In flight [SR6]
  - A UI test finds one row with the member count and a drawer link to the pull request
  - `docs/delivery.md` has a Serial runs section linking section 23

### Phase 5: Workflow kit

- [ ] `str-5.1` Add the serial run cases [SR7.4]
  - Kit cases cover members, the lease, a shortened run, a mid-run tick and a resume without runs, and pass through Avoozl's adapter
  - `npm run kit:docs` regenerates the scenarios page

### Phase 6: Proof

- [ ] `str-p1` Proof: a serial group lands as one pull request [SR8] (**MANUAL**)
  - Setup: a scratch repository in `pr` landing with `auto`, `squash` and required CI, and a spec whose phase holds four serial leaves then a parallel group
  - Action: Autopilot claims the phase; the reviewer requests changes once; a second run has its third member report `blocked` before committing
  - Expected: the first run lands as one pull request titled by SR5.3 with four ticks after one rework; the second lands its first two members and the third becomes ready
  - Expected result observed; receipt under `docs/evidence/`, screenshots checked and not kept in git

<!-- avoozl:graph start -->
```mermaid
flowchart TD
  subgraph s1["Phase 1: Workflow rules"]
    str_1_1["str-1.1 Write serial runs into Workflow v1"]
  end
  subgraph s2["Phase 2: Claiming a run"]
    str_2_1["str-2.1 Pick run members and the runTasks setting"]
    str_2_2["str-2.2 Claim a run with one lease"]
  end
  subgraph s3["Phase 3: Working and reviewing a run"]
    str_3_1["str-3.1 Brief and report each member"]
    str_3_2["str-3.2 Review the run as one"]
  end
  subgraph s4["Phase 4: Landing a run"]
    str_4_1["str-4.1 Land a run as one pull request"]
    str_4_2["str-4.2 Show a run in In flight"]
  end
  subgraph s5["Phase 5: Workflow kit"]
    str_5_1["str-5.1 Add the serial run cases"]
  end
  subgraph s6["Phase 6: Proof"]
    str_p1["str-p1 Proof: a serial group lands as one pull request (MANUAL)"]
  end
  str_1_1 --> str_2_1
  str_2_1 --> str_2_2
  str_2_2 --> str_3_1
  str_3_1 --> str_3_2
  str_3_2 --> str_4_1
  str_4_1 --> str_4_2
  str_4_2 --> str_5_1
  str_5_1 --> str_p1
```
<!-- avoozl:graph end -->
