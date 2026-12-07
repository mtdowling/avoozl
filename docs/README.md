# Epic delivery

An SDK team proposes work in Markdown and approves it by merging a spec PR.
Try the packaged example from the Avoozl checkout.

```sh
avoozl validate union-mapping --root pilot --json
```

- [Start an epic](../README.md) covers installation, GitHub setup, the
  laptop chat and the SDK example.
- [Task format](task-format.md) defines what an author can express in a
  spec, including parallel work, human tasks and linked specs.
- [GitHub workflow](github-workflow.md) defines how a pass finds approved
  work, shares claims, verifies a landing and reports a stalled task.
- [Keep CI moving](keep-ci-moving.md) matches slow-CI symptoms to the
  features and settings that keep an epic landing, including those still
  in progress.
- [Gate status](gate.md) describes the `avoozl/gate` status, its report
  and the workflows that post it.
- [Set up the gate](gate-setup.md) takes another repository from no setup
  to its first green `avoozl/gate`, with a private tracker, a required gate,
  a new major and undoing setup.
- [External runner](external-runner.md) describes the executable a team
  can provide when its own service hosts the workers and wakes the driver.
- [Epic skill](../skill/avoozl-epic/SKILL.md) gives a harness instructions
  to draft a spec, drive an epic, execute one assignment or review one lens.
- [Measure and fix repeated build work](../skill/avoozl-epic/references/build-savings.md)
  shows how the driver investigates a green build, estimates the time a fix
  could save and takes an accepted change through merge and verification.
