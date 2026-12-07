import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass } from "../src/pass.ts";
import { epicsAndSamples, loadApproved, mergedEpics } from "../src/source.ts";
import { Ledger } from "../src/state.ts";
import {
  Forge,
  markdown,
  now,
  settings,
  setup,
  slug,
  specRepo,
} from "./epic-fixtures.ts";

test("MQ19.4, MQ19.5: the runner gets every merged epic's samples from the reads that find the epics, with no read more", (t) => {
  const { root, commit } = specRepo(t, "caps"),
    sha = commit(markdown),
    hub = new Forge();
  hub.branches.set("main", sha);
  hub.mergedPull = () => ({
    sha,
    at: now,
    number: 93,
    merger: { login: "repo-maintainer", type: "User" },
    head: sha,
    commits: 1,
  });
  // The epic's state holds samples, as a pass that measured saved them.
  const key = `${slug}:main`,
    samples = {
      [key]: [
        {
          at: now,
          commit: "q1",
          building: 2,
          cap: 2,
          runnerWait: 10,
          execution: 10,
        },
      ],
    },
    ledger = new Ledger(hub, slug, "mapping");
  // A first pass opens the spec issue its state lives on.
  runPass(
    {
      ...setup().c,
      ...loadApproved(root, slug, settings, "mapping", hub),
      hub,
      ledger,
    },
    true,
  );
  const snap = ledger.read();
  ledger.save(snap, { ...snap.state, capSamples: samples }, sha, {});
  // Every GitHub call the fixture answers.
  const calls: string[] = [],
    api = hub.api.bind(hub),
    list = hub.list.bind(hub),
    issue = hub.trackingIssue.bind(hub);
  hub.api = <T>(e: string, m = "GET", i?: unknown): T => (
    calls.push(`${m} ${e}`), api<T>(e, m, i)
  );
  hub.list = <T>(e: string): T[] => (calls.push(`list ${e}`), list<T>(e));
  hub.trackingIssue = (...a) => (calls.push("tracking issue"), issue(...a));
  const count = (f: () => unknown) => {
    calls.length = 0;
    f();
    return calls.length;
  };
  const found = count(() => mergedEpics(root, slug, settings, hub));
  let got: ReturnType<typeof epicsAndSamples> | undefined;
  assert.equal(
    count(() => (got = epicsAndSamples(root, slug, settings, hub))),
    found,
  );
  assert.deepEqual(got!.names, ["mapping"]);
  assert.deepEqual([...got!.samples], [["mapping", samples]]);
  // A state read of its own, as round 2's pre-read made, costs more.
  assert.ok(
    count(() => {
      mergedEpics(root, slug, settings, hub);
      new Ledger(hub, slug, "mapping").read();
    }) > found,
  );
});
