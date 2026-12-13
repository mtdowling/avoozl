
**3 of 9 phases landed.** [Live merge queue](https://github.com/x/y/queue/main).

## 🙋 Needs a person

- `hold` [#5](https://github.com/x/y/pull/5) `a` / `p1`. Choose between the two wire formats: JSON or CBOR, as the spec's design asks. See the [stop comment](https://github.com/x/y/pull/5#issuecomment-43).
- `hold` [#6](https://github.com/x/y/pull/6) Fix the typo. No stop comment says why.
- `hold` [#9](https://github.com/x/y/pull/9) `a` / `p2`. Run the error suite on hardware. See the [stop comment](https://github.com/x/y/pull/9#issuecomment-45).
- [`specs/todo/bad.md`](https://github.com/x/y/blob/main/specs/todo/bad.md): fix the spec so the `graph` script takes it. Until then no session works it.
- `phase/a/p9` names no phase of a spec, and nothing touched it in over 12 hours. Delete the branch, which closes [#8](https://github.com/x/y/pull/8).
- `phase/gone/x` names no phase of a spec, and nothing touched it in over 12 hours. Delete the branch.

Held work gates 1 later phase of `a` and the spec `b`; the full graph is in the task graph of [`a`](https://github.com/x/y/blob/main/specs/todo/a.md).

## Specs

Specs that can move now come first, then held specs, then waiting specs (fewest gates ahead first).

| Spec | Progress | Next |
| --- | --- | --- |
| [`a`](https://github.com/x/y/blob/main/specs/todo/a.md) | 🟩🟩🟩⬜⬜⬜⬜⬜⬜⬜ 25% · 1/4 | `hold` ([#5](https://github.com/x/y/pull/5)) |
| [`c`](https://github.com/x/y/blob/main/specs/todo/c.md) | 🟩🟩🟩🟩🟩⬜⬜⬜⬜⬜ 50% · 1/2 | Waiting on [`b`](https://github.com/x/y/blob/main/specs/todo/b.md) |
| [`b`](https://github.com/x/y/blob/main/specs/todo/b.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/1 | Waiting on [`a`](https://github.com/x/y/blob/main/specs/todo/a.md) (draft [#7](https://github.com/x/y/pull/7)) |
| [`d`](https://github.com/x/y/blob/main/specs/todo/d.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/1 | Waiting on [`c`](https://github.com/x/y/blob/main/specs/todo/c.md) |

<!-- code-agent -->
<!-- spec-status -->
