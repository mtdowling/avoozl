# Set up the gate

`avoozl gate setup` gives a repository its own GitHub App and a caller of
Avoozl's released gate workflow, so the App posts `avoozl/gate` on each open
PR. Preview every write first, then run it. [Gate status](gate.md)
describes the status and what makes it green.

```sh
avoozl gate setup --repo example/widget --preview
avoozl gate setup --repo example/widget
```

## Before you start

- Install Avoozl and sign in to `gh` as described in
  [Start an epic](../README.md). Setup acts as your `gh` login.
- Own the repository, or be an owner of the organization that owns it.
  Each install creates its own private App on that account, and Avoozl
  publishes no shared App.
- Commit `.github/avoozl-toolkit.json` on the default branch, with this
  repository as a destination and the checks its CI reports, as in
  [Configure the tracker](github-workflow.md#configure-the-tracker).
- Let the repository's Actions settings run public reusable workflows and
  the actions the gate workflow uses. Setup names each one they block.

This policy makes `example/widget` its own tracker, with one `test` check.

```json
{
  "specsPath": "specs",
  "repositories": {
    "self": {
      "repository": "example/widget",
      "base": "main",
      "checks": [
        "test"
      ]
    }
  }
}
```

## Preview the writes

`--preview` reads the repository, its default branch, its Actions settings,
the `AVOOZL_APP_ID` variable, the `avoozl-gate` environment and its branch
policy, the caller files, the App's installations and the rulesets. It then
lists the writes setup would make, in this order, and makes none.

1. Create the App `Avoozl gate (OWNER)` from a manifest. The App is
   private, has no webhook and asks only for the permissions the gate
   workflow's tokens use.
2. Create the `avoozl-gate` environment with a policy that lets only the
   default branch deploy, store the App's key as its `AVOOZL_APP_KEY`
   secret, then set the repository variable `AVOOZL_APP_ID`.
3. Print the App's install URL, then open a PR on branch
   `avoozl/gate-setup` that adds the caller and hop workflows.

A rerun finds the App by its name or by `AVOOZL_APP_ID` and skips each write
whose result already holds. On a complete setup, setup makes no write and
says so. Setup also names each caller PR still waiting to merge and each
repository the installation doesn't cover.

## Run setup

```sh
avoozl gate setup --repo example/widget
```

Setup serves a page on `127.0.0.1` that sends the App manifest to GitHub.
Click **Create GitHub App** on GitHub. For a user the form is
`https://github.com/settings/apps/new`, and for an organization it is
`https://github.com/organizations/ORG/settings/apps/new`.

GitHub returns the App's key once. Setup keeps it in a private temporary
file, stores it as the environment secret and removes the file. It never
prints, logs or commits the key, and it sets `AVOOZL_APP_ID` last. The
caller skips every run until that variable exists.

Setup then prints the install URL and opens it in a browser when it can.
Install the App on `example/widget`. If the installation leaves out a
repository, setup names it. GitHub doesn't let a `gh` login list an App's
installations, so on a `gh` login setup can't tell what the installation
covers. It then prints the install URL on each run as a reminder, opens it only on
the run that creates the App, and `--require` takes the App's posted
`avoozl/gate` as proof of the install.

The caller PR adds two files, both pinned to `@v0`. Setup never pushes to
the default branch, and it leaves an existing caller as it is.

- `.github/workflows/avoozl.yml` holds the triggers, the event filter and
  the call to `mtdowling/avoozl/.github/workflows/avoozl-gate.yml@v0`, and
  passes `AVOOZL_APP_KEY` by name. It has no steps.
- `.github/workflows/avoozl-hop.yml` turns PR, review and merge queue
  events into a `workflow_run` event, with no secret and no permission.

```yaml
name: Avoozl
on:
  workflow_run:
    workflows: [Test, Avoozl hop]
    types: [completed]
  # The other triggers, with push only for the default branch.
permissions: {}
jobs:
  gate:
    # Followed by the event filter.
    if: vars.AVOOZL_APP_ID != ''
    uses: mtdowling/avoozl/.github/workflows/avoozl-gate.yml@v0
    permissions:
      actions: read
    secrets:
      AVOOZL_APP_KEY: ${{ secrets.AVOOZL_APP_KEY }}
```

Setup fills in the default branch and the names of the repository's CI
workflows. If an existing caller lacks a trigger or activity type, setup
names it. Review the PR and merge it.

Run setup again. It reports a complete setup and makes no write.

```sh
avoozl gate setup --repo example/widget
```

## See the first green gate

Open any PR on `example/widget`. When `test` passes on its head, CI's
completion runs the caller from the default branch, and the App posts
`avoozl/gate` with `success`. A task PR goes green only when the pass would
land it.

```sh
avoozl gate 7 --repo example/widget --json
gh api repos/example/widget/commits/HEAD_SHA/status --jq '.statuses[] | select(.context == "avoozl/gate")'
```

`avoozl gate` evaluates the PR from your checkout, and the `gh api` call
shows the status the App posted. Replace `HEAD_SHA` with the PR's head
commit.

`node scripts/check/gate-caller.ts --repo example/widget --app
avoozl-gate-example`, run from an Avoozl checkout, checks the same thing end to end. It opens a PR, waits for
a green `avoozl/gate` from the repository's App, checks that the run used
`avoozl-gate.yml` at the commit `v0` names, then closes the PR and deletes
its branch. It uses your `gh` login and writes no credential to a file.

## Use a private tracker

Keep specs in a private tracker such as `example/widget-plans` and the code
in a public destination such as `example/widget`. Both must have one owner,
because a private App installs only on the account that owns it. Setup
refuses a destination under another owner by name.

```sh
avoozl gate setup --repo example/widget-plans
```

For a tracker, setup also sets up each destination its `repositories`
names. The destination's caller passes the tracker, so its App token names
the destination and the tracker.

```yaml
    with:
      tracker: example/widget-plans
      repositories: widget-plans
```

The tracker's caller passes its destinations in the `destinations` input.
For each tracker event, the workflow sends an `avoozl-gate` dispatch to each
destination, with a token that names only them and asks only for Contents
write.

A public repository's Actions logs are public. With a private tracker, the
destination's job summary and artifact keep only the repository, PR, head,
state and description that its statuses already show. Task text reaches
the destination only when its policy sets `shareTaskText`.

To add a destination after the App exists, add it to the tracker's
`repositories`, generate a private key on the App's settings page and rerun
setup on the tracker with `--key`. Setup names the missing key and the page
when you leave `--key` out. It reads the key from that file and leaves the
file in place, so delete it yourself afterward.

```sh
avoozl gate setup --repo example/widget-plans --key ~/Downloads/avoozl-gate.pem
```

## Require the gate

Once the App has posted `avoozl/gate` on the repository, a person can make
the default branch's ruleset require it, with the App as its expected
source and strict checks on.

```sh
avoozl gate setup --repo example/widget --require
```

Setup names the repository, ruleset and rule and asks in the terminal.
When no ruleset targets the default branch, it offers to create one named
`Avoozl gate`. `--yes` skips only that question. Without a terminal, setup changes no
ruleset and prints the command to run. Before the App has posted a gate
status there, setup refuses. Leave `--require` to a person: the epic skill
tells agents not to run it.

With the gate required, GitHub refuses a status from anyone but the App,
and the pass records a landing by turning on auto-merge pinned to the head
instead of merging task and progress PRs itself.

## Use a merge queue

A base with GitHub's merge queue lands each PR through the queue, and the
gate posts `avoozl/gate` on each queued commit.
[Land through a merge queue](github-workflow.md#land-through-a-merge-queue)
describes the landing. Queues exist only in public repositories owned by
an organization and in private ones under GitHub Enterprise Cloud.

The hop workflow takes the queue's event, so the gate runs on each queued
commit.

```yaml
on:
  merge_group:
    types: [checks_requested]
```

A `merge_group` run uses the queued commit's copy of a workflow, so the
caller can't take that event and keep its key on the default branch. The
hop takes it with no secret and no permission, and its completion fires
`workflow_run` on the default branch. The caller's filter lets a
`workflow_run` whose `event` is `merge_group` through. The gate never
checks out or runs the queued commit's code. Each workflow that reports a
required check also needs `merge_group`, or the queue waits on a check
that never runs. `avoozl setup` names each one that lacks it, once per
queue base.

Set the queue in the same ruleset that requires `avoozl/gate`.

- `grouping_strategy` is `ALLGREEN`, so every queued commit must pass its
  required checks. With `HEADGREEN`, only a group's last commit must, and a
  PR whose own queued commit failed the gate could still land.
- `merge_method` matches the destination's `method`. The queue's method
  wins over the one Avoozl asks for, so a mismatch would land the PR
  another way.
- The ruleset has no bypass actors.

A rule that breaks either of the first two gives the task a `policy` row,
and `avoozl setup` notes it. To check the rule, read the base's rules.

```sh
gh api repos/example/widget/rules/branches/main --jq '.[] | select(.type == "merge_queue") | .parameters'
```

Lenses aren't required checks on a queue base. A lens reviews the PR's
own head, so no lens status is posted on a queued commit, and the queue
would time out waiting for one. The gate carries the head's lenses to the
queued commit instead. `avoozl setup` notes a required check that is an
`avoozl/lens/` context.

## Move to a new major

Callers run the workflow at `@v0`. Publishing `v0.4.0` moves the `v0` tag
to that release, so callers pick up fixes on their next run with no change.

A release gets a new major when a `v0` caller would need a change to its
file, App, environment or variables to keep posting `avoozl/gate`. That
covers a removed or renamed input or secret, a changed input type or
default, a newly required input or secret, a token permission the App
lacks, a trigger the caller lacks and a new status context. A change to
which conditions hold a head stays in the same major.

A new major leaves `v0` where it is, so `@v0` callers keep running. To move,
read the release notes, make the changes they name and rerun setup.

```sh
avoozl gate setup --repo example/widget --preview
```

Setup names a caller on an older major. Change `@v0` to `@v1` in
`.github/workflows/avoozl.yml` in a reviewed PR. To trust no tag at all,
pin a full commit SHA instead.

## Undo setup

Undo in this order, so no PR waits on a gate that no longer posts.

1. Remove the `avoozl/gate` rule from the default branch's ruleset under
   **Settings** > **Rules** > **Rulesets**.
2. Delete the variable. The caller skips every run without it.

   ```sh
   gh variable delete AVOOZL_APP_ID --repo example/widget
   ```

3. Delete the environment, which deletes its `AVOOZL_APP_KEY` secret.

   ```sh
   gh api -X DELETE repos/example/widget/environments/avoozl-gate
   ```

4. Open a PR that deletes `.github/workflows/avoozl.yml` and
   `.github/workflows/avoozl-hop.yml`, and merge it.
5. Uninstall the App, then delete it, from its page under **Settings** >
   **Developer settings** > **GitHub Apps** on the owning account.

Statuses the App already posted stay on their commits.
