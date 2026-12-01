# Task v1 reader cases

Give the reader the folder named by `specs` in each entry of `cases.json`.
Paths are relative to this directory. Some cases reuse Markdown from the
workflow examples. The input ends at the specs folder.

Compare the results with `expect`. `unblocked` lists the open leaves whose
prerequisites are complete, including manual leaves. `checked` lists checked
IDs. For each task named under `tasks`, compare the listed properties. `kind`
is `leaf` or `group`, `requires` lists direct prerequisite IDs, `acceptance`
contains one string per bullet, and `manual` identifies a person's leaf.
Array order matters for acceptance bullets. Task IDs and prerequisite IDs in
the other arrays compare as sets.

`diagnostics` lists the expected rule and the file and line that violate it.
Where `mentions` is present, the finding must also identify those locations or
that inclusion path. See [Task v1](../../docs/task-format.md#conformance).
