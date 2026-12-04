import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { release, type Run } from "../scripts/release.ts";

const HEAD = "a".repeat(40);

/** A checkout with `version`, and a fake git, gh and npm that record calls. */
function fixture(
  version: string,
  state: {
    dirty?: boolean;
    main?: string;
    tags?: readonly string[];
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "avoozl-release-test-"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "avoozl",
      version,
      repository: { url: "git+https://github.com/example/widget.git" },
    }),
  );
  const calls: string[] = [];
  const run: Run = (command, args) => {
    const call = [command, ...args].join(" ");
    calls.push(call);
    if (call === "git status --porcelain")
      return state.dirty ? " M src/cli.ts\n" : "";
    if (call === "git rev-parse HEAD") return `${HEAD}\n`;
    if (call === "git rev-parse origin/main") return `${state.main ?? HEAD}\n`;
    const tag = /^git ls-remote --tags origin refs\/tags\/(\S+)$/.exec(call);
    if (tag)
      return state.tags?.includes(tag[1])
        ? `${"b".repeat(40)}\trefs/tags/${tag[1]}\n`
        : "";
    return "";
  };
  return { root, calls, run, done: () => rmSync(root, { recursive: true }) };
}

const writes = (calls: string[]) =>
  calls
    .filter((c) => /^(npm|gh)/.test(c))
    .map((c) => c.replace(/\S*avoozl-release-[^/\\\s]*/, "TMP"));

test("GP11.2: release refuses a dirty checkout, a head off origin/main and an existing tag", () => {
  for (const [state, error] of [
    [{ dirty: true }, /uncommitted changes/],
    [{ main: "c".repeat(40) }, /is not origin\/main/],
    [{ tags: ["v1.2.0"] }, /Tag v1\.2\.0 already exists/],
  ] as const) {
    const f = fixture("1.2.0", state);
    assert.throws(() => release(f.run, f.root, () => {}), error);
    assert.deepEqual(writes(f.calls), [], "nothing is packed or published");
    f.done();
  }
});

test("GP11.2: a 0.x release refuses the same checks and leaves v0 alone", () => {
  for (const [state, error] of [
    [{ dirty: true, tags: ["v0"] }, /uncommitted changes/],
    [{ main: "c".repeat(40), tags: ["v0"] }, /is not origin\/main/],
    [{ tags: ["v0", "v0.3.1"] }, /Tag v0\.3\.1 already exists/],
  ] as const) {
    const f = fixture("0.3.1", state);
    assert.throws(() => release(f.run, f.root, () => {}), error);
    assert.deepEqual(
      writes(f.calls),
      [],
      "nothing is packed, published or moved",
    );
    f.done();
  }
});

test("GP11.1: a 0.3.x release publishes the tarball, then moves v0", () => {
  const f = fixture("0.3.1", { tags: ["v0", "v0.3.0"] });
  assert.equal(
    release(f.run, f.root, () => {}),
    "v0.3.1",
  );
  assert.deepEqual(writes(f.calls), [
    "npm pack --pack-destination TMP",
    `gh release create v0.3.1 ${join("TMP", "avoozl-0.3.1.tgz")} --repo example/widget --target ${HEAD} --title v0.3.1 --generate-notes`,
    `gh api -X PATCH repos/example/widget/git/refs/tags/v0 -f sha=${HEAD} -F force=true`,
  ]);
  f.done();
});

test("GP11.1: release publishes the tarball at origin/main, then moves vMAJOR", () => {
  const f = fixture("1.2.0", { tags: ["v1"] });
  const out: string[] = [];
  assert.equal(
    release(f.run, f.root, (s) => out.push(s)),
    "v1.2.0",
  );
  assert.deepEqual(writes(f.calls), [
    "npm pack --pack-destination TMP",
    `gh release create v1.2.0 ${join("TMP", "avoozl-1.2.0.tgz")} --repo example/widget --target ${HEAD} --title v1.2.0 --generate-notes`,
    `gh api -X PATCH repos/example/widget/git/refs/tags/v1 -f sha=${HEAD} -F force=true`,
  ]);
  assert.deepEqual(out, [
    `Released v1.2.0 at ${HEAD}.`,
    `Moved v1 to ${HEAD}.`,
  ]);
  f.done();
});

test("GP11.1: a new major creates its tag, and a 0.x release creates or moves v0", () => {
  const first = fixture("2.0.0", { tags: ["v1"] });
  release(first.run, first.root, () => {});
  assert.equal(
    writes(first.calls).at(-1),
    `gh api -X POST repos/example/widget/git/refs -f ref=refs/tags/v2 -f sha=${HEAD}`,
  );
  assert.ok(!first.calls.some((c) => c.includes("tags/v1 ")));
  first.done();
  const zero = fixture("0.3.0");
  const out: string[] = [];
  release(zero.run, zero.root, (s) => out.push(s));
  assert.ok(writes(zero.calls).at(-2)!.startsWith("gh release create v0.3.0"));
  assert.equal(
    writes(zero.calls).at(-1),
    `gh api -X POST repos/example/widget/git/refs -f ref=refs/tags/v0 -f sha=${HEAD}`,
  );
  assert.equal(out.at(-1), `Moved v0 to ${HEAD}.`);
  zero.done();
  const next = fixture("0.4.0", { tags: ["v0"] });
  release(next.run, next.root, () => {});
  assert.equal(
    writes(next.calls).at(-1),
    `gh api -X PATCH repos/example/widget/git/refs/tags/v0 -f sha=${HEAD} -F force=true`,
  );
  next.done();
});
