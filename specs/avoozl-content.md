---
repo: avoozl
category: Planning
---

# Content rules

## Requirements

### Introduction

This spec covers content rules: owner-defined rule sets that keep private
terms out of everything Avoozl writes or approves, and the content hook that
runs the same checks on an agent's own shell calls. Rule sets can come from
private terms files or from rules plugins
([avoozl-plugins](avoozl-plugins.md)).

#### Requirement 40: Content rules

Design §4.9.

1. Content rules SHALL have two layers. `.avoozl.json` (public, reviewed in
   Git) SHALL name which rule sets apply, to which repositories and
   boundaries, and with which action. A rule set's rules (its banned terms)
   SHALL come only from a private terms file outside Git or from an
   approved plugin (criterion 9), never from `.avoozl.json`, SQLite, or any
   tracked file, so that the list itself never lands in a repository.
2. A private terms file SHALL use the release scan's format (one
   `rule: regex` per line, `#` comments, matched per line and ignoring
   case). Avoozl SHALL refuse a terms file that Git tracks, or that sits
   inside a repository and is not ignored, and SHALL then treat its rule set
   as unavailable.
3. Avoozl SHALL check content at every boundary where it writes or approves
   content: `plan` (every spec file at approval), `github` (issue and pull
   request titles and bodies, comments and replies), `brief` (worker and
   reviewer briefs), `diff` (each worker's diff before it lands, added lines
   only), `intake`, `proposal` and `activity`. A rule set MAY narrow the
   boundaries and repositories it applies to; by default it applies to all
   of them but `intake`, which a set must name.
4. Text SHALL be decoded before matching (percent escapes, HTML character
   references, zero-width characters, backslashes), so that an encoded term
   still matches.
5. WHEN content matches a rule whose action is `block` (the default) THEN
   Avoozl SHALL NOT write or approve it, SHALL NOT redact or rewrite it, and
   SHALL open a decision for the owner that names the rule set, the rule id,
   the boundary, the target (file or field), and the line. WHEN the write
   comes from an agent's own tool call (a responder posting a reply, a
   worker reporting `done`) THEN Avoozl SHALL refuse that call with the
   same names, so the agent can fix it in the same session, and SHALL
   record the refusal without opening a decision.
6. A rule set MAY use action `report`, which writes the content and records
   the finding with a Kiro Crew notification. Built-in rule sets SHALL
   always block.
7. The owner SHALL be able to allow a blocked write once, with a reason.
   The allowance SHALL be recorded with who, why, and when, SHALL cover only
   that rule, that target, and that exact content (by hash), and SHALL be
   used up by the one write. The app page, the CLI and the
   `plans_content_admin` MCP tool SHALL allow; the tick SHALL NOT.
8. Receipts, events, decisions, notifications, logs, and the GitHub text
   Avoozl writes SHALL NOT contain a matched private term in clear text;
   they SHALL show the rule set, the rule id, and the location. The app page
   MAY show the matched line on demand by reading it again from its source,
   and SHALL NOT store it.
9. A private plugin SHALL be able to supply rule sets through the plugin
   system (Requirement 34): a plugin part `rules`, loaded only after a
   person approves its exact version and hash, whose rules stay in memory
   and are never written to SQLite, receipts, or Git.
10. WHEN a rule set that `.avoozl.json` names is unavailable (terms file
    missing or refused, plugin missing, unapproved, or broken, or a rule that
    does not compile) THEN every boundary it covers SHALL fail closed: Avoozl
    SHALL write nothing there and SHALL open one decision naming the rule
    set and why it is unavailable. The tick SHALL finish everything the rule
    set does not cover.
11. Matching SHALL run within a time limit per check (2 seconds). A check
    that runs past it SHALL count as unavailable (criterion 10), so that a
    slow pattern can neither stop the tick nor let content through.
12. The plans-repo leak screen (Requirement 28.7, 28.8), the reply screen
    (design §4.7), and the secret screen on markers and publications SHALL
    be built-in rule sets of this feature. Configuration SHALL NOT turn a
    built-in rule set off.
13. The release leak scan (Requirement 24.2) SHALL use the same terms file
    parser and matcher, and SHALL keep its public rules and its terms file
    location. For private-term findings it SHALL print the rule id and the
    file and line, not the matched line.
14. Public Avoozl files SHALL name no company-internal tool, term, or rule
    (Requirement 34.10). Tests SHALL use only fake terms files and a fake
    rules plugin kept in the test tree.
15. A terms file MAY hold allow lines that cancel false positives.
    `allow: regex` SHALL cancel a match of any rule in that file on the same
    line; `allow <rule>: regex` SHALL cancel a match of only that rule. A
    match SHALL be dropped only when an allow pattern matches the same line
    the rule matched (an added line, for diffs). Allow patterns SHALL use
    the terms' case and regex rules and limits, and SHALL be kept and never
    echoed like terms: a cancelled match SHALL NOT be recorded as a finding,
    though a count of allowed matches per rule MAY be reported. A bad allow
    pattern, or `allow <rule>` naming a rule the file does not have, SHALL
    be a line-numbered error that does not repeat the line. Allow lines
    SHALL apply only to the owner's terms files: built-in rule sets SHALL be
    unchanged and keep only Allow once, and a rules plugin's set SHALL be
    refused if it returns allow patterns. The release scan SHALL accept
    allow lines in its terms file, applying them to that file's rules only,
    never to its public rules.
16. Settings > Content rules SHALL offer Design a rule set, which opens a
    chat seeded with the shipped `avoozl-rules` skill. The chat SHALL
    suggest rule and allow lines and SHALL NOT write a terms file; the
    person saves terms in the editor. The button and the skill SHALL warn
    that terms typed into a chat stay in its transcript.
17. Residual risk: text a worker writes to GitHub itself, such as `gh`
    comments, does not pass through Avoozl and is not checked by content
    rules. The pre-push hook checks the diff, and quoted outside text in
    briefs (Requirement 10.4) narrows what can steer it.

#### Requirement 85: The content hook

Design §6.14. Usage in `docs/content-hook.md`.

1. Avoozl SHALL ship a hook command, `avoozl content hook`, that any agent
   can run as a pre-tool-use command before each shell call. It SHALL read
   the call from stdin and, for these writes, run content rules
   (Requirement 40) before they run: `gh issue` and `gh pr` writes, `gh api`
   with a write method or body fields, and `git commit`, `git tag` and
   `git push`. It SHALL check the text, the labels, the branch name, and,
   for `git push` and `gh pr create`, the commit messages and added lines
   the call would publish.
2. WHEN a rule matches, or a rule set the repository needs is unavailable,
   THEN the hook SHALL refuse the call (exit code 2) and name the rule set,
   rule id and place, never the matched text (Requirement 40.8). WHEN the
   text cannot be read from the call, because it comes from a shell
   expansion, THEN the hook SHALL refuse it and say why, so the agent can
   write the text to a file and pass the file.
3. The docs SHALL say the hook's limit: it reads the call, not what a script
   or interpreter does when run, so a write made inside a script,
   `python -c`, or a build tool is not seen, and nothing cleans up such a
   write afterward.
5. Public Avoozl files, tests and docs SHALL use only fake terms, and SHALL
   describe the private side as internal names and company hosts.

## Design

#### 4.9 Content rules

Requirement 40. Private terms include internal system names, private
repository names, hostnames, and file locations.
`src/app/content/content-rules.ts` holds one matcher for every boundary.

##### Facts

| # | Fact | Evidence |
| --- | --- | --- |
| F67 | The release scan keeps public rules (secrets, home and temp paths) in the script and reads private terms from an untracked file, `rule: regex` per line with `#` comments, at `$AVOOZL_RELEASE_TERMS` or `.avoozl/local/release-terms.txt`. A missing file prints a warning and the scan goes on. | `scripts/check/release-scan.ts`; `src/app/content/content-rules.ts` `parseTerms` |
| F68 | `findPlanningLeak` decodes percent escapes and HTML character references, drops zero-width characters and backslashes, and matches the planning repository's `owner/name` with whitespace allowed between its characters, ignoring case. It returns `{field, form}`, never the text. | `src/app/content/content-rules.ts` `findPlanningLeak` |
| F69 | `screenReply` checks a reply per line against a secrets table, a paths table, and this machine's own roots. It returns `{kind, line}` and never the matched text. `postReply` refuses with 422 and posts nothing. | `src/app/github/github-respond.ts` `screenReply`, `postReply` |
| F70 | `secretReason` is a secrets table with a high-entropy check. It refuses workspace publications with 422 and a reason. | `src/app/content/content-rules.ts` `secretReason`; `src/app/workspace/workspace-repository.ts` |
| F71 | The secrets tables of F67, F69 and F70 differ in patterns and coverage. | Same files |
| F74 | `.avoozl/local/` is ignored (`local-ignore.ts` adds it for workspaces). Machine-local settings live at `~/.config/avoozl/config.json`, and shared configuration refuses absolute paths. | `src/app/workspace/local-ignore.ts`; `src/app/settings/layered-config.ts` |

##### Policy

```json
{
  "contentRules": {
    "sets": [
      {
        "id": "company-terms"
      },
      {
        "id": "public-only",
        "action": "block",
        "boundaries": [
          "github",
          "diff"
        ],
        "repositories": [
          "example/app"
        ]
      },
      {
        "id": "trial-hostnames",
        "action": "report"
      },
      {
        "id": "example-rules",
        "plugin": "example-rules"
      }
    ]
  }
}
```

- A set with no `plugin` reads its terms file from the path machine-local
  settings give in `contentRules.terms.<id>`, else
  `.avoozl/local/content-rules/<id>.txt` in the workspace. The path stays
  on the machine (F74).
- `plugin` names a `plugins` entry (§4.8) whose plugin provides `rules`.
- Validation refuses an unknown boundary, an unknown repository, a duplicate
  `id`, an `id` starting with `builtin:`, a `plugin` that names no entry,
  and any key that could hold a rule (`terms`, `patterns`, `rules`,
  `pattern`, `regex`).
- Before loading a terms file, `gitExposure` asks Git whether it is tracked
  or inside a repository without being ignored.

##### Boundaries

| Boundary | What is checked | Where | On a match |
| --- | --- | --- | --- |
| `plan` | Every spec file an agent saves, and every spec file at approval | `enforceSpec`: refuse mode for an agent's save, decide mode at approval | A save is refused with set, rule, file, and line; an approval is refused and opens a decision |
| `github` | Every GitHub write Avoozl makes | `guardGitHub` wraps the client in `operations.ts`; review output; responder replies | The write is refused; Avoozl's own write opens a decision |
| `brief` | Worker, reviewer and fix-task briefs, and stop reasons | Before a brief is sent (`delivery.ts`, `flow-line.ts`, `epic-context.ts`) | Brief not sent; decision |
| `diff` | Added lines, commit messages and ref names of a push | `avoozl content check --push`, the pre-push hook in each worktree Avoozl prepares (`push-head.ts`) | Push stopped, naming the rule |
| `activity` | Each activity log row | `activity-log.ts`, notification sinks | The row is saved redacted; no decision opens |
| `intake` | Incoming items | Only for a set that names it | The item is quarantined with a decision |

Sets may also list `proposal`, which matches nothing. The content hook
(§6.14) runs the same checks on an agent's shell call.

##### Built-in rule sets

Built-in sets (`BUILTIN_SETS`) are out of configuration's reach:

| Set | From | Applies at |
| --- | --- | --- |
| `builtin:planning-repository` | `findPlanningLeak` (F68), plans-repo mode only | Linked branches, steering, briefs and pull requests |
| `builtin:reply-safety` | `screenReply` (F69) | Responder replies |
| `builtin:published-secrets` | `secretReason` (F70) | Workspace publications |
| `builtin:privacy` | `src/app/content/privacy.ts` | `github` text, and a pushed diff's commit messages, ref names and added lines |

The secrets tables (F71) stay separate.

##### Matching

`check({boundary, repository, target, text, added})` returns findings as
`{set, rule, boundary, target, line}`, never the matched text.

Rules come from people the machine's owner trusts, but the text they run on
is untrusted. Each check runs in a `worker_threads` worker; a timeout makes
the sets in that check unavailable for it. A terms file holds at most 2,000
rules.

##### Decisions and allow once

A block opens one decision per set and target. **Allow once**
(`content.allow`) stores the SHA-256 of the exact content; the next write of
that content at that target passes that rule once. The allow record names
who did it. The tick settles an unavailable set's decision when the set is
available again.

##### Rules plugins

A `rules` plugin's contract has one call, `ruleSets()`, returning
`{sets: [{id, version, rules: [{id, pattern}]}]}`. The usual consent, child
process, contract check, and time limit apply. Findings record the set's
`version`.

##### Allowed patterns

R40.15. Example terms file:

```text
codename: \bzorblat\b
host: \bbuild\d+\.corp\.example\b
allow: \bzorblat-public\b
allow host: \bbuild0\.corp\.example\b
```

Allow patterns run in the same worker under the same time limit. `check`
returns only a count of allowed matches per set and rule.

##### Design choices

| Choice | Reason |
| --- | --- |
| Two layers: sets in `.avoozl.json`, terms outside Git | Reviewers see which rules apply; the list itself never lands in a repository |
| One matcher; built-in screens are built-in sets | One place to fix decoding and to prove findings never carry text |
| Built-in sets cannot be turned off | They guard credentials and plans-repo mode |
| Block and ask, never redact (except activity rows) | A silent rewrite changes meaning without anyone seeing it |
| Agent calls are refused in-call; Avoozl's own writes open a decision | The agent can fix its own text at once |
| Pre-push hook | A pushed branch on a public repository is already public |
| Fail closed when a set is unavailable | A missing file must not quietly turn the feature off |
| Allow once by content hash | One reviewed exception does not weaken the rule for the next write |
| Time limit in a worker thread | A synchronous regex cannot be stopped from the same thread |
| `report` action | A company can try a new list on real traffic before it blocks |

#### 6.14 The content hook

Requirement 85.

`avoozl content hook` (`src/app/content/content-hook.ts`) splits the shell
line into commands and, for a write command, takes the text, labels and
branch from its arguments. For `git push` and `gh pr create` it runs the
`diff` boundary over the commits not yet on the base branch. It uses the
`github` and `diff` boundaries and the repository's rule sets as they are.
A refusal goes to stderr. Unreadable text includes `$(...)`, `$VAR`, and a
here-document it cannot see.

shortcut: the hook reads command text. Upgrade when agent writes go through
one tool.

---

## Tasks

### Phase 10: Content rules

- [x] `10.1` Matcher [R40.2, R40.4, R40.11, R40.13] (§4.9, F67, F68)
  - `src/app/content/content-rules.ts` holds the terms parser, the decoder, and `check`; each check runs in a `worker_threads` worker, and a timeout or a rule that does not compile is unavailable; `scripts/check/release-scan.ts` imports the parser and matcher.
- [x] `10.2` Policy [R40.1, R40.2, R40.10] (§4.9, F74)
  - `contentRules.sets` in `.avoozl.json` with validation per §4.4 and §4.9; terms paths per §4.9; refuse a terms file Git tracks or would track (`git ls-files`, `git check-ignore`); Settings lists each set with its source kind and availability, never its rules.
- [x] `10.3` Built-in sets [R40.12] (§4.9, F68–F71)
  - Put `findPlanningLeak` (`builtin:planning-repository`), `screenReply` (`builtin:reply-safety`), and `secretReason` with `validateMarker`'s path and planning-repository checks (`builtin:published-secrets`) behind `check`, at today's boundaries with today's patterns, decoding, and refusal messages; every existing test for these screens passes unchanged.
- [x] `10.4` Local boundaries [R40.3, R40.5] (§4.9)
  - `plan.create`, `plan.save`, and `plan.propose` refuse a planner draft in-call; `lintSpec` adds `content.match` diagnostics over every spec file and `avoozl/manifest.json`; `plans_report` `done` refuses a commit whose added lines match; `plans_prepare_worktree` installs a `pre-push` hook (`avoozl content check --push`) in that worktree only, not the main checkout's hooks; local integration holds a matching diff with a decision; lines already in the base never match.
- [x] `10.5` Decisions and allow once [R40.5–R40.8] (§4.9)
  - **Allow once** from the app page or CLI only (the MCP tools sessions call get 403; the tick and example installation cannot); `report` sets record the finding in the Delivery view with one Kiro Crew notification; a test greps SQLite, events, decisions, and notification payloads for each fake term, plain and encoded, and finds none.
- [x] `10.6` GitHub boundaries, after 4.3, 4.8 [R40.3, R40.5] (§4.9)
  - GitHub boundaries, after 3.7, 3.15, 4.3, 4.4, 4.8
  - Issue titles and whole bodies before each create or update in projection; Release and Iteration values before each Project field write; every comment Avoozl writes (breakdown previews, published summaries, steering replies) and responder replies; candidate pull request titles, bodies, commit messages, and added diff lines each tick, which block completion and open a decision as 4.8 does. A match writes nothing for that issue, item, or comment and the tick goes on.
- [x] `10.7` Rules plugins, after 8.6 [R40.9, R40.14] (§4.9)
  - Plugin kind `rules` beside `route` and `tracker`; contract call `ruleSets()` returning `[{id, version, rules: [{id, pattern}]}]`, schema-checked; a fake rules plugin under `test/fixtures/plugins/`, covered by the 7.4 and 8.8 scans.
- [x] `10.8` Allowed patterns [R40.15, R40.13] (§4.9)
  - Parsed by `parseTerms` and `checkTermsText`; `checkRuleSets` refuses a set with `allow`; the Rule builder gets an Allow row with an optional rule picker, the File view reads allow lines, Try it strikes through allowed matches; How rules work and `docs/plugins.md` updated; tests for allow-all, allow-one-rule, a non-matching line still blocking, built-ins unaffected, no echo, the release scan, and builder and File view round trip.
- [x] `avoozl-p28` P28 Proof: content rules with fake terms and a fake rules plugin [R40] (§4.9)
  - Expected: (1) the save is refused in-call naming `fake-terms`, `codename`, `design.md`, and the line, and no decision opens; (2) approval is refused with a `content.match` diagnostic and a decision; allow once records who, why, and the hash and the next approval passes; the changed line is blocked again; (3) that issue is not written and a decision opens, and the other issue is projected; (4) no Release write and a decision naming `fake-plugin-set`; (5) `done` is refused in-call, the hook stops the push, and the fixed commit is accepted and integrates; the base file never blocks; (6) `b` does not complete and a decision opens; (7) both refusals match today's messages and the existing screen tests pass unchanged; (8) the brief is sent, and the Delivery view shows one `fake-paths` finding with one notification; (9) the missing file blocks every boundary `fake-terms` covers with one decision while uncovered work goes on; the tracked file is refused; the crashed plugin makes only `fake-plugin-set` unavailable; the slow rule times out in about 2 seconds, its set fails closed, and the tick finishes; (10) validation refuses the `terms` key, and the MCP allow gets 403; (11) zero hits anywhere, and the release scan prints `codename` with file and line but not the line.
  - A receipt under docs/evidence/ records the setup, the action, what was observed, and the verdict.
  - Setup: an isolated temporary workspace in plans-repo mode with a sample code repository in the test tree and a fake GitHub client that records every write; terms file `.avoozl/local/content-rules/fake-terms.txt` with `codename: \bzorblat\b` and `host: \bbuild\d+\.corp\.example\b`; a second set `fake-paths` (action `report`, rule `share: \bfileshare/teams\b`) whose terms file sits outside the workspace and is named in machine-local settings; the fake rules plugin `fake-rules` from `test/fixtures/plugins/`, approved, supplying set `fake-plugin-set` with `project: \bproject-?x\b`; `.avoozl.json` naming all three; an approved spec with leaves `a -> b` and one milestone.
  - Action: (1) the planner saves a draft whose `design.md` says "zorblat"; (2) a person puts the same line in `tasks.md` and approves, allows once with a reason, approves again, then changes that line to another "zorblat" sentence and approves; (3) project with one issue title holding `zorbl&#97;t`; (4) rename the milestone to "Project X launch" and sync; (5) worker `a` adds a line naming `build7.corp.example`, reports `done`, then pushes; it removes the line and reports again; a base file already holding the hostname stays untouched; (6) leaf `b`'s pull request body names "zorblat"; (7) the responder posts a reply holding a GitHub-token-shaped string, then one naming the planning repository; (8) a brief quotes an issue line matching `fake-paths`; (9) delete `fake-terms.txt` and tick; restore it and `git add -f` it; make `fake-rules` crash; add a rule `(a+)+$` and check a 40-character run of `a` ending in `!`; (10) add a `terms` key to `.avoozl.json`; call allow once through the MCP tool a session uses; (11) grep SQLite, events, decisions, notification payloads, the fake GitHub writes, and Git history for each fake term, plain and encoded; run the release scan with `fake-terms.txt` as `$AVOOZL_RELEASE_TERMS` over a fixture that names "zorblat".
  - Failure means: content rules leak the terms they guard, let a match through, or stop the tick.
  - Next decision: narrow the boundaries to GitHub writes and diffs only, or move matching into a plugin child process instead of a worker thread.
