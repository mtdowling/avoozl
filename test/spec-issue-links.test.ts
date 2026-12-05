import { test } from "node:test";
import assert from "node:assert/strict";
import { withRevision } from "../src/checklist.ts";
import { runPass } from "../src/pass.ts";
import { atMinute, setup, slug } from "./epic-fixtures.ts";

const at = `https://github.com/${slug}`,
  sha = "0123456789abcdef0123456789abcdef01234567",
  base = {
    sha,
    revision: "r1",
    actor: "owner",
    via: "merged PR",
    pull: 21,
    at: atMinute(0),
  };
const region = (...lines: string[]) =>
  ["<!-- avoozl-revision -->", ...lines, "<!-- /avoozl-revision -->"].join(
    "\n",
  );

test("IS10.1, IS10.2: a new approved revision moves both links in one body edit", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const issue = hub.tickets[0];
  assert.ok(
    issue.body!.includes(
      region(
        `- Spec: [specs/mapping.md](${at}/blob/approved/specs/mapping.md) at \`approved\``,
        "- Approved by #11",
      ),
    ),
  );
  hub.issueWrites = [];
  runPass(c, true);
  assert.deepEqual(hub.issueWrites, []);
  const later = {
    ...c,
    approvals: {
      mapping: {
        ...c.approvals.mapping!,
        sha,
        pull: 30,
        path: "specs/done/delivery/mapping.md",
      },
    },
  };
  runPass(later, true);
  assert.deepEqual(hub.issueWrites, [`body #${issue.number}`]);
  assert.ok(
    issue.body!.includes(
      region(
        `- Spec: [specs/done/delivery/mapping.md](${at}/blob/${sha}/specs/done/delivery/mapping.md) at \`0123456789ab\``,
        "- Approved by #30",
      ),
    ),
  );
  assert.equal(issue.body!.match(/avoozl-revision -->/g)?.length, 2);
});

test("IS10.3: an older one-line revision is replaced and other text is kept", () => {
  const body = [
    "<!-- avoozl-spec:mapping -->",
    "",
    "Approved revision abc123.",
    "",
    "A note from a person.",
  ].join("\n");
  assert.equal(
    withRevision(body, slug, { ...base, path: "specs/mapping/" }),
    [
      "<!-- avoozl-spec:mapping -->",
      "",
      region(
        `- Spec: [specs/mapping](${at}/tree/${sha}/specs/mapping) at \`0123456789ab\``,
        "- Approved by #21",
      ),
      "",
      "A note from a person.",
    ].join("\n"),
  );
  // A body with no revision gets one after its marker line.
  assert.equal(
    withRevision("<!-- avoozl-spec:mapping -->\n\nNote.", slug, base),
    [
      "<!-- avoozl-spec:mapping -->",
      "",
      region("- Spec at `0123456789ab`", "- Approved by #21"),
      "",
      "Note.",
    ].join("\n"),
  );
});

test("IS10.1: a revision with no PR links its commit and says so", () => {
  assert.ok(
    withRevision("", slug, { ...base, pull: 0, path: "specs/a.md" }).includes(
      `- Approved by commit [\`0123456789ab\`](${at}/commit/${sha}), pushed with no PR`,
    ),
  );
});
