---
name: writing-documentation
description: Write or review Avoozl documentation, specs, CLI help and agent skills. Use when changing the README, a document, a proposal or instructions for a coding harness.
---

# Documentation style

Name the subject, show it working and explain what the reader needs for the
next step. Open with a sentence-case heading, at most two introductory
sentences and a small example.

```sh
avoozl validate union-mapping --root pilot --json
```

- Describe the current behavior in active voice. Name the command, file,
  Git ref or actor that performs each action. Use the installed `avoozl`
  command in examples.
- Give each section one subject. Link related concepts using relative Markdown
  links. Keep all docs in the root `README.md`, one section per subject.
- Use imperative instructions in skills, SHALL for spec requirements and
  observable acceptance criteria for tasks. Use fictitious public names.
- Tag fenced blocks with their language. Pretty-print every JSON block with
  `JSON.stringify(value, null, 2)`. Generate epic dependency images with
  `avoozl graph`. Use `--draft` for a spec in the checkout.
- Hard-wrap prose at 80 columns, use straight quotes and leave a blank line
  between blocks. Markdown formatting is manual.
