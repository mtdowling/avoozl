// The workflow kit's early review probes (rule 22): a case's `early` is read
// through Avoozl's own checkpoint push, pull request write and landing code,
// over real git (a bare origin) and a fake GitHub. workflow-kit/README.md
// documents the case field and the probes.
import { integrateVerified } from "../delivery/delivery.ts";
import { type Checkpoint, listCheckpoints } from "../delivery/checkpoints.ts";
import { readEarlyBody } from "../landing/early-body.ts";
import { type EarlyGitHub, takeCheckpoints } from "../landing/early-review.ts";
import { landingQueue } from "../landing/landing-queue.ts";
import { landPullRequests } from "../landing/pr-landing.ts";
import { git } from "./delivery-fixture.ts";
import { earlyWorld } from "./early-world.ts";
import { fakeGithub } from "./fake-pull-github.ts";
import { seedClaims } from "./fixtures.ts";

// One checkpoint as a case writes it. `taken` says an earlier tick already
// took it; the others are pending when the case's tick runs.
export interface KitCheckpoint {
  commit: string;
  ready: string;
  underway?: string;
  criteria?: number[];
  taken?: boolean;
}
export interface KitEarly {
  // The repository's `landing.earlyReview` (true unset), and `landing.pr`
  // (`draft` unset).
  setting?: boolean;
  pr?: "draft" | "ready" | "auto";
  // False: another runner holds the newest lease.
  holder?: boolean;
  checkpoints: KitCheckpoint[];
  // Content hits in the push of a checkpoint.
  hits?: { checkpoint: string; file: string; line: number; rule: string }[];
  // True: the worker reports done and verification passes after the ticks.
  done?: boolean;
  // The required check's run when the task is done: its `conclusion`, and
  // whether it `started` before or after the pull request left draft.
  checks?: { conclusion: string; started: "before" | "after" };
}
export interface EarlyCase {
  early?: KitEarly;
}

const TASK = {
  task: "p-2",
  spec: "parser",
  branch: "avoozl/parser/p-2",
  title: "Report unknown tokens",
  acceptance: [
    "An unknown token is reported with its line and column",
    "Parsing continues after an unknown token",
  ],
};
const DRAFT_ENDS = "2026-11-25T12:00:00Z";

// Runs the case and answers `earlyPush` (each checkpoint commit that reached
// the claim branch in the case's tick, and whether it was a fast-forward),
// `earlyOpen` (each pull request opened), `earlyEdit` (the checkpoint each
// body edit names), `earlyReady` (whether Avoozl marked a pull request ready
// for review), `earlyRefuse` (each refused checkpoint and its rules), and,
// for a done task, `earlyWaiting` (what landing waits for) and
// `earlyMerged`.
export async function earlyProbes(testCase: EarlyCase) {
  const early = testCase.early as KitEarly,
    world = earlyWorld({
      ...TASK,
      repository: early.setting === false ? { earlyReview: false } : {},
    }),
    github = fakeGithub(world),
    opened: { draft: boolean; base: string }[] = [],
    names = new Map<string, string>(),
    hits = new Map<string, { target: string; line: number; rule: string }[]>(),
    create = github.createPullRequest;
  github.createPullRequest = async (repository, input) => {
    opened.push({ draft: Boolean(input.draft), base: String(input.base) });
    return create(repository, input);
  };
  try {
    for (const point of early.checkpoints) {
      const row = world.checkpoint({
        ready: point.ready,
        underway: point.underway ?? "",
        criteria: point.criteria ?? [],
      });
      // Not pending yet: the case's tick takes the later ones.
      world.store.put("task_checkpoints", {
        ...row,
        state: (point.taken ? "pending" : "waiting") as Checkpoint["state"],
      });
      names.set(row.commit, point.commit);
    }
    for (const hit of early.hits ?? []) {
      const commit = [...names].find(
        ([, name]) => name === hit.checkpoint,
      )?.[0];
      if (commit)
        hits.set(commit, [
          ...(hits.get(commit) ?? []),
          { target: hit.file, line: hit.line, rule: hit.rule },
        ]);
    }
    if (early.holder === false)
      await seedClaims(world.store, { other: [TASK.task] });
    const tick = () =>
        takeCheckpoints(world.store, {
          github: github as unknown as EarlyGitHub,
          workspaceRoot: world.root,
          scan: (_root, range) => hits.get(range.head) ?? [],
        }),
      tip = () => {
        try {
          return git(world.origin, "rev-parse", TASK.branch);
        } catch {
          return null;
        }
      };
    await tick();
    const rows = () => listCheckpoints(world.store, TASK.task);
    for (const row of rows())
      if ((row.state as string) === "waiting")
        world.store.put<Checkpoint>("task_checkpoints", {
          ...row,
          state: "pending",
        });
    const before = {
      tip: tip(),
      edits: github.calls.updated.length,
      opened: opened.length,
    };
    await tick();
    const after = tip(),
      pushed =
        after && after !== before.tip
          ? [
              {
                commit: names.get(after) ?? after,
                fastForward:
                  !before.tip || isAncestor(world.origin, before.tip, after),
              },
            ]
          : [],
      probes: Record<string, unknown> = {
        earlyPush: pushed,
        earlyOpen: opened.slice(before.opened),
        earlyEdit: github.calls.updated.slice(before.edits).map((body) => {
          const short = readEarlyBody(body)?.short ?? "";
          return (
            [...names].find(([commit]) => commit.startsWith(short))?.[1] ?? null
          );
        }),
        earlyRefuse: rows()
          .filter((row) => row.state === "refused")
          .map((row) => ({
            checkpoint: names.get(row.commit),
            rules: [...new Set((row.findings ?? []).map((hit) => hit.rule))],
          })),
      };
    if (early.done) {
      const checks = early.checks ?? {
        conclusion: "success",
        started: "after",
      };
      github.setChecks(checks.conclusion);
      github.setTimes({
        started:
          checks.started === "before"
            ? "2026-11-25T10:00:00Z"
            : "2026-11-25T12:05:00Z",
        readyAt: DRAFT_ENDS,
      });
      world.done();
      await integrateVerified(world.store);
      await landPullRequests(world.store, {
        github,
        workspaceRoot: world.root,
        rounds: 2,
        config: { landing: { pr: early.pr ?? "draft" } },
      });
      probes.earlyWaiting =
        landingQueue(world.store, { repositoryId: "app", base: "main" })[0]
          ?.waiting?.reason ?? null;
      probes.earlyMerged = github.calls.merged.length > 0;
    }
    probes.earlyReady = github.calls.ready.length > 0;
    return probes;
  } finally {
    world.close();
  }
}

function isAncestor(root: string, older: string, newer: string) {
  try {
    git(root, "merge-base", "--is-ancestor", older, newer);
    return true;
  } catch {
    return false;
  }
}
