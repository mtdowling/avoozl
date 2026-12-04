# Set up Avoozl

For a new repo, tell the user you'll look for the checks their SDK already
runs for the setup PR. In Codex, run this from the SDK checkout.

```sh
~/.local/share/avoozl-epic/node_modules/.bin/avoozl setup --harness codex --json
```

## Prepare the laptop

Use `--harness claude` for Claude Code. With another harness, omit
`--harness` and read the `skill` path in the JSON report. The default
registers the skill for both Codex and Claude Code.
Pass `--repo OWNER/TRACKER` when specs live in a different GitHub repo.
Setup reports its `state`, registrations, installed `skill` path and next
`prompt`. A missing policy is an expected handoff to the chat. Setup
returns a failing exit status for a failed prerequisite or GitHub check.
Resolve the reported step in this chat. For `github-login`, run
`gh auth login` and give the user the sign-in step. For `github-cli`, use
the laptop's tool manager to install `gh`. For `tracker-policy`, connect
the tracker below. For `policy`, the merged policy can't land or verify
task PRs: its `detail` names each problem, such as a merge method the
repository disallows or an approval no one but the PR author could give.
Offer a policy PR that fixes them in the user's terms. Bring each
`warnings` entry, such as a base that doesn't require the policy's
checks, to the user, and leave branch rules to them. For an access or
network failure, resolve access before proposing a policy.

If the private binary is missing, use `avoozl setup` from `PATH` when
available. If neither CLI provides `setup`, install the release with npm
and Node 22.18 or later. This example selects Codex.

```sh
npm exec --yes --package=https://github.com/mtdowling/avoozl/releases/download/v0.3.2/avoozl-0.3.2.tgz -- avoozl setup --harness codex --json
```

Use the private CLI at `~/.local/share/avoozl-epic/node_modules/.bin/avoozl`
on later passes. Setup preserves existing skill registrations. If another
skill occupies a registration path or the harness reads instructions by path,
use the installed `skill` path from the report.

## Connect the tracker

1. Use the requested tracker and destination. If setup began in the SDK,
   use its GitHub remote unless the team names a separate tracker. If setup
   began in the toolkit checkout, use the team's SDK or ask which repo.
   Check the login's access to both. Driving requires write access.
2. Read `.github/avoozl-toolkit.json` on the tracker's GitHub default
   branch. Reuse the merged policy. If a setup PR is already open, return
   its link and continue there. Distinguish a missing file from a repo
   access or network error before proposing a new policy.
3. When a policy is missing, inspect the destination branch rules and
   recent PR check runs for exact check names. Use the team's specs
   directory and review rules. The toolkit requires at least one independent
   check and defaults to one independent review and human merging. Ask
   about unresolved destinations, checks or review choices. For automatic
   landing, verify the required up-to-date check protection described in
   the [GitHub workflow](../../../docs/github-workflow.md).
4. Follow the publishing steps below. Show the setup PR link, the checks
   it proposes and who reviews or merges task PRs. If the user wants to
   plan an epic, ask what they want to ship or start drafting the outcome
   they supplied while the setup PR is in review. Once the rules are on
   the default branch, run `status --list --repo OWNER/TRACKER --json`.
   If the list is empty, offer to draft a spec. To inspect a completed
   epic, run `status SPEC` by name. Merging a spec PR authorizes its
   tasks. For a setup-only request, finish with the PR and the team's
   next step.

## Publish from this chat

`avoozl setup` checks the GitHub login and repo access. Test Git from the
chat that will publish the branch. For a new setup or first spec PR, find
any existing PR first. In the target repo's checkout, verify the push URL
and choose the actual feature branch for the PR. Substitute its name for
`avoozl-setup` below. Check the push before promising a PR link.

```sh
git remote get-url --push origin
git push --dry-run --no-verify origin HEAD:refs/heads/avoozl-setup
```

For an HTTPS remote on `github.com`, if Git asks for credentials or fails
to authenticate and `gh` is signed in, use its credential helper just for
this command. Run it separately so the harness can approve the command.

```sh
git -c credential.https://github.com.helper= -c 'credential.https://github.com.helper=!gh auth git-credential' push --dry-run --no-verify origin HEAD:refs/heads/avoozl-setup
```

Prepare the changes on the feature branch in a separate worktree so the
user can keep working in their checkout. After a successful preview,
use the same remote, ref and credentials for the real push. Omit both
`--dry-run` and `--no-verify` so the normal pre-push hooks run. Open the PR
with `gh pr create` and report its returned URL. A preview tests Git's
connection. If the push or PR creation fails, report which step failed.

If the harness denies an operation, honor the denial across tools. Finish
the draft locally if possible. Give its branch or file and one next action
for the failed step, such as "Allow this chat to push branch `avoozl-setup`,
then tell me to retry." If the branch is on GitHub but PR creation failed,
give the compare link to open the PR. On retry, reuse the branch and look
for the PR again.
