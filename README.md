# Avoozl

Merge a Markdown spec PR to authorize an epic. Your coding harness uses
Avoozl to claim ready tasks and learn which PRs have landed.

> Drive this repo.

The chat checks every five minutes by default for approved epics, changes
to their PRs and tracking issues, and newly opened issues that affect them.
To follow one epic, say "Drive union-mapping."

In the [SDK example](pilot/specs/todo/sdk/union-mapping.md), a developer reviews a
PR defining how Smithy unions map to the language. Once that PR lands, two
workers can implement the generator and write its fixtures in parallel. A
third task tests both changes together. The release owner signs off last.

![Task dependencies for the union mapping SDK example](docs/images/union-mapping.svg)

## Set up once

From your SDK's GitHub checkout, install the release and register the
driver with Node 22.18 or later and npm.

```sh
npm exec --yes --package="https://github.com/mtdowling/avoozl/releases/download/v0.2.3/avoozl-0.2.3.tgz" -- avoozl setup
```

Run that command again to upgrade an older installation. If you already
have this release on your `PATH`, run `avoozl setup`. Setup installs the
toolkit for future sessions, registers the driver skill for Codex and
Claude Code, and checks Git, your `gh` login and repo access.
Use `--harness codex` or `--harness claude` to register
just one. Use `--repo OWNER/TRACKER` if your specs live in another repo.

Open a coding chat in the SDK checkout and paste the prompt setup prints.
For a new repo the chat finds or opens one PR proposing which checks and
reviews task PRs need. It asks what you want to ship so you can start
drafting a spec while your team reviews setup. The next teammate goes
straight to picking an approved epic or drafting a new one.

When it needs to publish, the chat tests Git from that session. For a
GitHub HTTPS checkout it can use your `gh` login for the push. If the
session blocks a push or PR, the chat gives you the next action and keeps
your draft for the retry. Other harnesses can read the installed
`SKILL.md` path from `avoozl setup --json`.

Once the skill is available, you can also ask it for the work you want.
If "What needs me on `union-mapping`?" discovers missing setup, the chat
offers to handle it and return to your question. See the
[setup instructions](skill/avoozl-epic/references/setup.md).

Repo watches, PR conversation monitoring, slow-loop recovery and build-savings
guidance were added after v0.2.3. To use them from source, run these commands
in an Avoozl checkout, replacing the path with your SDK checkout.

```sh
npm ci
npm run build
node dist/cli.js setup --root /path/to/your/sdk
```

## Drive an epic from a laptop

1. **Propose the work.** Ask the harness to draft `union-mapping.md` in
   the tracker's configured specs directory, with ordered tasks and
   acceptance criteria. Run `avoozl validate
   union-mapping` in the tracker and open an ordinary PR. Merge it after
   review. The next pass can now claim the first task.
2. **Start the driver.** Open a chat in the tracker checkout and use the
   request above with the installed skill. In Codex, you can prefix the
   request with `/goal`. This chat is where you follow the epic. It tells
   you what has landed, who owns each open task PR, what it can land for
   you, and which decisions are yours. It keeps a stable session ID and
   gives each coding worker its own worktree. If the harness cannot delegate,
   the driver can execute a task itself.

   The driver links new epic PRs, reads comments, reviews and inline replies,
   and sends task feedback to the worker. When a reviewer needs your
   decision, the driver brings the question and its link to this chat.
   You can also ask "what needs me?" or "what landed since I left?" at
   any time. The driver reports what each verified merge unlocked. When
   work stalls, it inspects the affected PR or worker, acts within the approved
   task, and checks whether the fix worked. It also looks for repeated work
   in successful builds. If frontend edits keep recompiling unchanged C
   dependencies, it can show the runs, estimate the time a cache would save
   and ask, "Want me to land this fix?" Say yes and it drives the spec PR,
   implementation PR and checks, then reports the verified merge and
   measured savings. Required human reviews still come to their owners.
   See [how the driver measures savings and lands the fix](skill/avoozl-epic/references/build-savings.md).

3. **Review the PR.** The chat returns its GitHub link. Review and merge
   there. To let the harness land eligible routine PRs, tell it to
   "land `mapping-generator` when green" or "land routine work for this
   epic." It carries that instruction on subsequent passes. A required
   independent review still needs a different GitHub login from the PR
   author. Have the worker open the PR under its own login if you will
   personally review it.
4. **Resume where you left off.** The harness runs another pass after a
   merge or at the reported next check. While the laptop sleeps, claims
   and PRs stay on GitHub. Reopen the chat with the same GitHub login and
   session ID. It can reconnect to the existing work and report what
   needs attention.

The chat uses the CLI that setup installed. To run the same commands in
your shell, add its directory to `PATH`. From a tracker checkout, choose a
unique session ID once and reuse it on every pass.

```sh
export PATH="$HOME/.local/share/avoozl-epic/node_modules/.bin:$PATH"
SESSION_ID=alice-union-watch
avoozl status --list
avoozl advance union-mapping --session "$SESSION_ID" --json
avoozl status union-mapping
```

From an SDK checkout, add `--repo OWNER/TRACKER` to select its tracker.
Avoozl scopes new claims to that SDK. GitHub task issue assignees can
reserve work for specific developers. The laptop chat owns its wake-ups.
A team that already runs coding agents can drive the same workflow with
an [external runner](docs/external-runner.md).

To run task PRs in a shadow repository and land the finished epic in the
real repository through one final PR, see
[Integrate from a shadow repository](docs/github-workflow.md#integrate-from-a-shadow-repository).

## See the task graph

Ask your driver to "show me the epic as an image." To open or share the
same SVG yourself, save it from a tracker checkout. Each arrow leads from
a prerequisite to the task it unlocks. A card links to the PR once Avoozl
observes it. Use the epic name to see its final graph after completion.

```sh
avoozl graph union-mapping > union-mapping.svg
avoozl graph --list > epics.svg
avoozl graph union-mapping --draft > draft.svg
```

## Try the SDK example on GitHub

Use a disposable GitHub repository with a `main` branch. On a PR branch
in that checkout, copy the installed example and download its toolkit.

```sh
cp -R "$HOME/.local/share/avoozl-epic/node_modules/avoozl/pilot/." .
mkdir -p .github/avoozl
gh release download v0.2.3 --repo mtdowling/avoozl --pattern avoozl-0.2.3.tgz --output .github/avoozl/toolkit.tgz
```

In `.github/avoozl-toolkit.json`, replace `example/sdk-pilot` and
`sdk-owner` with your repository and reviewer. Commit the example and the
tarball in the PR. The supplied check installs it offline. Merge the spec
PR and require the `SDK pilot` check on `main`. For automatic landing,
follow the [branch protection rules](docs/github-workflow.md#verify-a-landing).
Start the watch as above.

To exercise a spec written during delivery, use the parent example in
[Task format](docs/task-format.md#write-a-spec-then-run-it). Merge the parent
while the child file is absent. Confirm that only the authoring task has
an assignment. Write the child with a parallel group of two tasks and merge
it on the claim's PR. Restart the watch with the same session ID. Check that
the two parallel child tasks keep
their own attempts and the acceptance task waits for both merge commits.
For a review-gated task, request changes on its PR and approve the repaired
head. The [GitHub workflow](docs/github-workflow.md) describes the feedback
and wait measurements to inspect during the pilot.
