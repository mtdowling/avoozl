
**2 of 16 phases landed.** [Live merge queue](https://github.com/x/y/queue/main).

## 🙋 Needs a person

- `hold` [#5](https://github.com/x/y/pull/5) `a` / `p1`. Choose between the two wire formats: JSON or CBOR, as the spec's design asks. See the [stop comment](https://github.com/x/y/pull/5#issuecomment-43).
- `hold` [#6](https://github.com/x/y/pull/6). No stop comment says why.
- `hold` [#9](https://github.com/x/y/pull/9) `a` / `p2`. Run the error suite on hardware. See the [stop comment](https://github.com/x/y/pull/9#issuecomment-45).
- `hold` [#10](https://github.com/x/y/pull/10). No stop comment says why.
- [`specs/todo/bad.md`](https://github.com/x/y/blob/main/specs/todo/bad.md): fix the spec so the `graph` script takes it. Until then no session works it.
- `phase/a/p9` names no phase of a spec, and nothing touched it in over 12 hours. Delete the branch, which closes [#8](https://github.com/x/y/pull/8).
- `phase/gone/x` names no phase of a spec, and nothing touched it in over 12 hours. Delete the branch.

Held work gates 1 later phase of `a` and the spec `b`; the full graph is in the task graph of [`a`](https://github.com/x/y/blob/main/specs/todo/a.md).

## Specs

Unlocked specs can move now or wait only on a person. Waiting specs list what has to land first.

### Unlocked (3)

| Spec | Progress | Next |
| --- | --- | --- |
| [r](https://github.com/x/y/blob/main/specs/todo/r.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/1 | In progress ([claim branch](https://github.com/x/y/tree/phase/r/all), no PR yet) |
| [y](https://github.com/x/y/blob/main/specs/todo/y.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/2 | In progress ([#11](https://github.com/x/y/pull/11)) |
| [a](https://github.com/x/y/blob/main/specs/todo/a.md) | 🟩🟩🟩⬜⬜⬜⬜⬜⬜⬜ 25% · 1/4 | `hold` ([#5](https://github.com/x/y/pull/5)) |

### Waiting (8)

| Spec | Progress | Next |
| --- | --- | --- |
| [c](https://github.com/x/y/blob/main/specs/todo/c.md) | 🟩🟩🟩🟩🟩⬜⬜⬜⬜⬜ 50% · 1/2 | waiting on [b](https://github.com/x/y/blob/main/specs/todo/b.md) |
| [b](https://github.com/x/y/blob/main/specs/todo/b.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/1 | waiting on [a](https://github.com/x/y/blob/main/specs/todo/a.md) (draft [#7](https://github.com/x/y/pull/7)) |
| [d](https://github.com/x/y/blob/main/specs/todo/d.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/1 | waiting on [c](https://github.com/x/y/blob/main/specs/todo/c.md) |
| [g](https://github.com/x/y/blob/main/specs/todo/g.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/1 | waiting on [c](https://github.com/x/y/blob/main/specs/todo/c.md), [d](https://github.com/x/y/blob/main/specs/todo/d.md) |
| [g2](https://github.com/x/y/blob/main/specs/todo/g2.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/1 | waiting on [c](https://github.com/x/y/blob/main/specs/todo/c.md) |
| [q](https://github.com/x/y/blob/main/specs/todo/q.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/1 | waiting on [g](https://github.com/x/y/blob/main/specs/todo/g.md) |
| [q2](https://github.com/x/y/blob/main/specs/todo/q2.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/1 | waiting on [g2](https://github.com/x/y/blob/main/specs/todo/g2.md) |
| [zx](https://github.com/x/y/blob/main/specs/todo/zx.md) | ⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0% · 0/1 | waiting on [y](https://github.com/x/y/blob/main/specs/todo/y.md) |

<!-- code-agent -->
<!-- spec-status -->
