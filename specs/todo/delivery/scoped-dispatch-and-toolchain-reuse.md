---
repo: self
category: Delivery
coverage: required
---

# Scope task dispatch and reuse verified toolchains

A driver can advance selected tasks within an epic. Workers can run checks
with a verified compiler that another step has already built.

```sh
avoozl advance release-tools --session local-drive \
  --only linux-package --land linux-package
```

An epic can have several ready tasks when a developer is following just one
change. The landing option authorizes merges, and the same pass can still
claim unrelated ready tasks. Separately, check, build, and test workers can
each start a compiler bootstrap when their assignments omit the compiler
the parent already built.

## Requirements

### Requirement DR1: Select which tasks a pass can advance

1. `advance` SHALL accept repeatable `--only TASK` options for approved leaf
   task IDs in the epic. An unknown ID or a group ID SHALL fail before the
   pass makes any persistent changes.
2. With a selection, the pass SHALL read prerequisite and existing claim
   state for the full epic and scope task actions to the selected leaves.
   Actions include claims, assignments, repair and review dispatch, base
   updates, and merges. A blocked selection SHALL report its prerequisite
   without claiming it.
3. The selection SHALL preserve existing approval, ownership, readiness,
   and landing rules. `--land` SHALL continue to authorize landing
   independently. A pass without `--only` SHALL behave as it does today.

### Requirement DR2: Pass a verified toolchain to workers

1. An assignment SHALL be able to carry an optional reference to a
   prepared toolchain. Its manifest SHALL identify the producer repository
   and revision, effective build-input digest, target platform and
   architecture, toolchain compatibility, and artifact digest. The
   host SHALL resolve the reference using its existing workspace or
   artifact access.
2. The host contract SHALL let check, build, and test workers verify the
   manifest against their requested inputs and reuse the same matching
   artifact. A missing, incompatible, or corrupt artifact SHALL follow the
   existing build path. Required check results SHALL stay bound to the
   commit each check actually ran against.
3. Worker results SHALL report whether they reused or built the toolchain,
   the reason for any fallback, and the elapsed time for the toolchain
   step.

## Tasks

- [ ] `worker-delivery` Improve scoped epic delivery (**PARALLEL**)
  - [ ] `advance-scope` Limit advance actions to selected leaves [DR1]
    - A fixture with two independent ready leaves claims and dispatches only
      the selected leaf. A blocked selection names its dependency, and
      an unknown selector leaves the tracker and branches untouched.
    - Tests cover repair, review, base update and landing behavior with a
      selector, independent landing authorization, and a pass with no
      selector.
  - [ ] `worker-toolchain` Reuse a prepared toolchain
    - [ ] `toolchain-manifest` Carry toolchain manifests [DR2.1]
      - An assignment round-trips a manifest and its artifact reference. A
        host that omits the optional input still receives a usable grant.
    - [ ] `toolchain-reuse` Verify toolchains and report reuse [DR2.2, DR2.3]
      - A fixture gives one prepared compiler to check, build, and test
        workers. Each verifies the same artifact and performs zero additional
        compiler builds.
      - A missing artifact and mismatched input, platform, or artifact
        digests each use the normal build path. Results report the fallback
        and elapsed time, and a check still reports the actual commit it ran.
