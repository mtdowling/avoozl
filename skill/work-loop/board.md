# Board

Part of the [work-loop](SKILL.md) skill. Its names, such as `REPO`, `BASE` and
`SESSION`, mean what the skill says.

With `BOARD` set to `OWNER/NUMBER`, the loop moves the cards that no
built-in workflow moves, as repo-setup's
[board](../repo-setup/board.md#the-board) says. Read the board's IDs
once per session:

```sh
gh project view NUMBER --owner OWNER --format json --jq .id
gh project field-list NUMBER --owner OWNER --format json --jq '.fields[] | select(.name == "Status")'
```

The first gives `PROJECT`. The second gives the Status field's `id`,
`FIELD`, and each lane's option `id`. Move an issue or PR at `URL` to
the lane whose option is `OPTION`:

```sh
item=$(gh project item-add NUMBER --owner OWNER --url URL --format json --jq .id)
gh project item-edit --id "$item" --project-id PROJECT --field-id FIELD --single-select-option-id OPTION
```

`item-add` returns the card already on the board, or adds one.

- **Claim.** A PR whose body says `Closes #N` links issue `N`, and the
  board's `Pull request linked to issue` workflow moves its card to In
  progress. A destination PR and a writing task's PR have no `Closes`
  line, so move those issues to In progress after the draft PR opens.
- **Ready.** No workflow fires when a draft becomes ready. Move each
  issue the PR works, and the PR, to In review right after
  `gh pr ready`.

The board only shows state: the issues and PRs hold it. A board write
that fails, such as on a token with no `project` scope, never stops the
turn. Log `{"event":"board","issue":N,"lane":"In review","result":"error"}`
and go on, or `"result":"ok"` when it works.
