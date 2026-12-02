// Avoozl's reference adapter for the workflow kit's scenarios. A scenario is
// a list of steps, each `{runner, do, ...args, expect?}`, and `do` is one of
// STEPS. This adapter runs each step with Avoozl's own code against a bare
// local git remote and a fake GitHub API (workflow-kit-world.mjs), then
// answers the probes the scenario's `then` lists.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseSpec } from "../specs/spec-plans.ts";
import {
  cacheClaim,
  cachedOwnClaims,
  claimBranch,
  claimOf,
  deleteClaim,
  deleteOwnClaim,
  leaseSigner,
  parseLease,
  refreshClaims,
  renewMembers,
  renewWait,
  resumable,
  resumeClaim,
} from "../workers/claims.ts";
import { memberHold } from "../workers/serial-runs.ts";
import { pushHead, sourceRegistry } from "../landing/push-head.ts";
import { landedWork, taskRevision } from "../workers/claim-rules.ts";
import { doneBranch, integrationBase } from "../specs/integration-base.ts";
import { landingAction } from "../landing/landing-action.ts";
import {
  guardedFastForward,
  headGuardedMerge,
} from "../landing/guarded-push.ts";
import { tickBranch } from "../specs/spec-ticks.ts";
import type { Case } from "../../../workflow-kit/load.ts";
import {
  claim,
  type KitCase,
  linkedOf,
  MetaStore,
  ready,
  type Specs,
  specHolds,
  specsOf,
} from "./workflow-kit-adapter.ts";
import { found } from "./view-shapes.ts";
import { GIT_ENV, REPOSITORY, World, gitSync } from "./workflow-kit-world.ts";

// The adapter contract: what a runner does for each `do`.
export const STEPS = [
  "next",
  "claim",
  "readLeases",
  "renew",
  "takeOver",
  "push",
  "land",
  "recover",
  "mergePr",
  "deleteBranch",
  "restart",
  "shorten",
];

const taskParts = (task: string) => task.split("/");
const generationOf = (ref: string) => Number(ref.split("/").pop());
const HOUR = 3600 * 1000;

// A runner's cache: the claim rows Avoozl keeps, and the one repository,
// checked out at the runner's checkout.
class RunnerStore extends MetaStore {
  root: string;
  constructor(root: string) {
    super();
    this.root = root;
  }
  // The store's generic list; a runner's only table is its repository.
  list<T>(kind: string): T[] {
    return (
      kind === "repositories" ? [{ github: REPOSITORY, root: this.root }] : []
    ) as T[];
  }
}
type Runner = ReturnType<typeof runnerState>;
// A step's arguments, as the case lists them.
interface StepArgs {
  task?: string;
  branch?: string;
  afterHours?: number;
  wait?: { until: string; reason: string };
  files?: Record<string, string>;
  mode?: string;
  pr?: string;
  checks?: string;
  interrupt?: string;
  // A run's later members, as `spec/task` (rule 23.5), and how many of them
  // a shortened run keeps (23.10).
  members?: string[];
  keep?: number;
}
// What a step answers: the probes its `expect` may name.
type StepResult = Record<string, unknown>;
const taskOfArgs = (args: StepArgs) => found(args.task, "task");

// What a runner holds between steps: the checkout it works in, the ready
// list and leases it last read, and the task text its lease recorded.
function runnerState(
  world: World,
  name: string,
  login: string,
  defaultBranch: string,
) {
  const root = world.clone(name);
  return {
    name,
    login,
    root,
    github: world.github(name, login),
    ready: [] as string[],
    leases: {} as Record<string, number[]>,
    recorded: {} as Record<string, { title?: unknown; acceptance?: unknown }>,
    // The later members of each run it claimed, as `spec/task` (rule 23.5).
    members: {} as Record<string, string[]>,
    claimed: undefined as string | null | undefined,
    paused: false,
    pushes: [] as string[],
    store: new RunnerStore(root),
    defaultBranch,
  };
}

export async function scenario(read: Case) {
  // The case.json shape is the kit's contract; the reader keeps it as JSON.
  const testCase = read as KitCase,
    defaultBranch = testCase.runner.defaultBranch,
    world = new World({
      files: testCase.files,
      branches: testCase.origin.branches,
      defaultBranch,
      deleteBranchOnMerge: testCase.repository?.deleteBranchOnMerge,
    }),
    runners = new Map(
      Object.entries(testCase.runners).map(([name, login]) => [
        name,
        runnerState(world, name, login, defaultBranch),
      ]),
    ),
    login = Object.values(testCase.runners)[0],
    // The scenario's clock: a step's `afterHours` count from its start.
    start = Date.now(),
    clock = (args: StepArgs) => start + (args.afterHours ?? 0) * HOUR;
  try {
    // The specs as each spec's done branch holds them: a branch named for the
    // spec when origin has one, else the specs branch (workflow rule 14.6).
    const specsBranch = testCase.runner.specsBranch ?? defaultBranch,
      treeOf = () => {
        const files = world.specFiles(specsBranch);
        for (const file of Object.keys(files)) {
          const spec = /^\.kiro\/specs\/([^/]+)\//.exec(file)?.[1];
          if (spec && world.has(spec))
            Object.assign(
              files,
              Object.fromEntries(
                Object.entries(world.specFiles(spec)).filter(([name]) =>
                  name.startsWith(`.kiro/specs/${spec}/`),
                ),
              ),
            );
        }
        return files;
      },
      view = (asLogin: string) => ({
        runner: { login: asLogin, defaultBranch, specsBranch },
        origin: {
          branches: world.branches(),
          mergedPullHeads: world.mergedHeads(),
        },
        issues: testCase.issues,
      }),
      sync = (runner: Runner, branch: string) => {
        gitSync(runner.root, ["fetch", "-q", "origin"]);
        gitSync(runner.root, [
          "checkout",
          "-q",
          "-B",
          branch,
          `origin/${branch}`,
        ]);
      },
      taskOf = (files: Record<string, string>, task: string) => {
        const [spec, id] = taskParts(task);
        return parseSpec({
          name: spec,
          exists: true,
          files: specsOf(files)[spec],
          linked: linkedOf(specsOf(files)),
        }).proposals.find((item) => item.id === id);
      },
      env = GIT_ENV,
      registry = sourceRegistry({ [REPOSITORY]: { url: world.origin } });

    // What GitHub holds: each branch's head, and each pull request's state.
    const githubState = () => ({
        refs: new Map(world.refs().map((r) => [r.ref, r.object.sha])),
        pulls: world.pulls.map((p) => `${p.number}:${p.merged}`),
      }),
      githubWrites = (
        before: ReturnType<typeof githubState>,
        after: ReturnType<typeof githubState>,
      ) =>
        [...new Set([...before.refs.keys(), ...after.refs.keys()])].filter(
          (ref) => before.refs.get(ref) !== after.refs.get(ref),
        ).length +
        after.pulls.filter((pull) => !before.pulls.includes(pull)).length;

    // The branch a task's work lands on, and the one that gets its tick.
    const placeOf = async (task: string) => {
      const [spec] = taskParts(task),
        specs = specsOf(treeOf()),
        base = await integrationBase(spec, {
          linked: linkedOf(specs),
          exists: (name) => world.has(name),
          fallback: defaultBranch,
        }),
        holds = Object.keys(world.specFiles(base)).some((file) =>
          file.startsWith(`.kiro/specs/${spec}/`),
        );
      return {
        base,
        done: doneBranch(base, {
          fallback: defaultBranch,
          specs: testCase.runner.specsBranch,
          holds,
        }),
      };
    };

    // A task's tick, with every member of its run (rule 23.13).
    const tick = (runner: Runner, branch: string, task: string) => {
      const [spec, id] = taskParts(task);
      return tickBranch(runner.root, {
        branch,
        files: [
          {
            spec,
            ids: [
              id,
              ...(runner.members[task] ?? []).map((name) => taskParts(name)[1]),
            ],
          },
        ],
        env,
      });
    };

    // A claim that is gone after landing: its leases go with it (20.5).
    const finish = (runner: Runner, task: string) =>
      deleteOwnClaim(
        runner.store,
        runner.github,
        REPOSITORY,
        taskParts(task)[1],
      ).catch(() => false);

    const OPS: Record<
      string,
      (runner: Runner, args: StepArgs) => Promise<StepResult>
    > = {
      next: async (runner) => {
        const files = treeOf(),
          list = await ready(view(runner.login), specsOf(files));
        runner.ready = list;
        return { ready: list };
      },

      claim: async (runner, args) => {
        const files = treeOf(),
          specs = specsOf(files),
          // Rule 12.2: a named task is claimed only while it is ready, as
          // the runner's own claims come only from its ready list.
          order = args.task
            ? (await ready(view(runner.login), specs)).filter(
                (name) => name === args.task,
              )
            : runner.ready;
        const claimed = await claim(
          view(runner.login),
          specs,
          order,
          runner.github,
          {
            raw: true,
            root: runner.root,
            members: args.members,
          },
        );
        if (!claimed || !("task" in claimed)) {
          runner.claimed = null;
          return { claimed: null };
        }
        const { id, planId } = claimed.task,
          key = `${planId}/${id}`;
        runner.claimed = key;
        for (const name of [key, ...(args.members ?? [])]) {
          const member = found(taskOf(files, name), name);
          runner.recorded[name] = {
            title: member.title,
            acceptance: member.acceptance,
          };
        }
        if (args.members?.length) runner.members[key] = args.members;
        cacheClaim(runner.store, REPOSITORY, {
          spec: planId,
          task: id,
          branch: claimed.branch,
          sha: claimed.head,
          own: true,
        });
        sync(runner, claimed.branch);
        return {
          claimed: claimed.branch,
          base: claimed.base,
          lease: claimed.lease,
        };
      },

      readLeases: async (runner, args) => {
        const task = taskOfArgs(args),
          [spec, id] = taskParts(task),
          refs = await runner.github.branchesUnder(
            REPOSITORY,
            `avoozl-lease/${spec}/${id}/`,
          ),
          generations = refs
            .map((item) => generationOf(item.ref))
            .sort((a, b) => a - b);
        runner.leases[task] = generations;
        return { generations };
      },

      // Avoozl's own renewal of the runner's lease (15.6), with the `Wait:`
      // and `Reason:` lines of a timed wait when `wait` is given. Answers the
      // `Wait:` line the newest lease commit on origin now carries.
      renew: async (runner, args) => {
        const [spec, id] = taskParts(taskOfArgs(args));
        await refreshClaims(runner.store, runner.github);
        await renewWait(
          runner.store,
          runner.github,
          REPOSITORY,
          id,
          args.wait ?? null,
          clock(args),
        );
        const [newest] = world
          .refs(`avoozl-lease/${spec}/${id}/`)
          .sort((a, b) => generationOf(b.ref) - generationOf(a.ref));
        return {
          wait:
            parseLease(
              world.git(["log", "-1", "--format=%B", newest.object.sha]),
            ).wait?.until ?? null,
        };
      },

      // Avoozl's own claims read, then its resume, with the clock
      // `afterHours` on: the next lease and the takeover commit, which
      // fences the old holder out (15.7, 15.8).
      takeOver: async (runner, args) => {
        const task = taskOfArgs(args),
          [spec, id] = taskParts(task),
          now = clock(args);
        await refreshClaims(runner.store, runner.github);
        // Rule 15.7: only a runner the spec is assigned to resumes it.
        const assigned = !(
            await specHolds(view(runner.login), specsOf(treeOf()))
          ).held.has(spec),
          claimed = assigned ? claimOf(runner.store, REPOSITORY, id) : null,
          taken =
            claimed && resumable(claimed, testCase.runner.staleHours ?? 24, now)
              ? await resumeClaim(runner.github, {
                  repository: REPOSITORY,
                  claim: claimed,
                  // The task text approved now goes in the new lease (15.7).
                  task: {
                    id,
                    planId: spec,
                    title: taskOf(treeOf(), task)?.title,
                    acceptance: taskOf(treeOf(), task)?.acceptance,
                  },
                  signer: await leaseSigner(runner.root),
                })
              : null;
        if (claimed && taken) {
          // The run's members come from the lease it took over (23.5).
          const members = (taken.lease.members ?? []).map(
            (member) => `${spec}/${member.id}`,
          );
          runner.claimed = task;
          for (const name of [task, ...members]) {
            const item = found(taskOf(treeOf(), name), name);
            runner.recorded[name] = {
              title: item.title,
              acceptance: item.acceptance,
            };
          }
          if (members.length) runner.members[task] = members;
          cacheClaim(runner.store, REPOSITORY, {
            ...claimed,
            sha: taken.head,
            own: true,
            lease: taken.lease,
          });
        }
        return { holder: Boolean(taken), lease: taken?.lease.ref ?? null };
      },

      // A restart from an empty cache: the runner reads its claims back
      // from origin, and knows its own by their leases (15.7). The task
      // text its lease recorded stays, as the lease commit keeps it.
      restart: async (runner) => {
        runner.store = new RunnerStore(runner.root);
        await refreshClaims(runner.store, runner.github);
        return {
          claims: cachedOwnClaims(runner.store).map(
            (claim) => `${claim.spec}/${claim.task}`,
          ),
        };
      },

      push: async (runner, args) => {
        const branch = args.branch ?? claimBranch(asTask(taskOfArgs(args)));
        // A claim branch is pushed from the runner's own checkout, as it last
        // read it. Any other branch is read fresh.
        if (args.branch || !hasLocal(runner.root, branch)) sync(runner, branch);
        else gitSync(runner.root, ["checkout", "-q", branch]);
        const files = args.files ?? {
          [`work/${runner.name}-${runner.pushes.length + 1}.txt`]: "work\n",
        };
        for (const [file, text] of Object.entries(files)) {
          fs.mkdirSync(path.dirname(path.join(runner.root, file)), {
            recursive: true,
          });
          fs.writeFileSync(path.join(runner.root, file), text);
        }
        gitSync(runner.root, ["add", "-A"]);
        gitSync(runner.root, ["commit", "-q", "-m", `Work by ${runner.name}`]);
        // Avoozl's own push: it reads the claim's leases first (15.3), and
        // git refuses what is not a fast-forward.
        let push = "accepted";
        try {
          await pushHead(
            runner.root,
            {
              repository: REPOSITORY,
              branch,
              commit: gitSync(runner.root, ["rev-parse", "HEAD"]),
            },
            registry,
            { scan: () => [], since: world.head(defaultBranch), env },
          );
        } catch {
          push = "rejected";
        }
        runner.pushes.push(push);
        return { push };
      },

      land: async (runner, args) => {
        const task = taskOfArgs(args),
          [spec, id] = taskParts(task),
          branch = claimBranch({ id, planId: spec }),
          mode = args.mode ?? testCase.landing?.mode ?? "direct",
          { base, done } = await placeOf(task),
          current = taskOf(treeOf(), task);
        // Rule 15.10: a changed task text is neither landed nor ticked.
        if (
          taskRevision(runner.recorded[task], found(current, task)) !== "land"
        )
          return { action: "none", revision: "redo-or-stop" };
        // Rules 23.6 and 23.7: a run lands only while every later member is
        // as its lease recorded it, unticked and claimed by no one else.
        const members = runner.members[task] ?? [],
          ticked = tickedTasks(treeOf()),
          hold = memberHold(
            members.map((name) => {
              const now = taskOf(treeOf(), name);
              return {
                id: name,
                changed:
                  !now || taskRevision(runner.recorded[name], now) !== "land",
                ticked: ticked.includes(name),
                claimed: world.has(claimBranch(asTask(name))),
              };
            }),
          );
        if (hold) return { action: "hold", reason: hold };
        gitSync(runner.root, ["fetch", "-q", "origin"]);
        const decide = () =>
          landingAction({
            mode,
            pr: args.pr ?? testCase.landing?.pr,
            checks: (args.checks ?? "pass") === "pass",
            baseMoved: !isAncestor(world, world.head(base), world.head(branch)),
            base,
            done,
          });
        let plan = decide();
        // Rule 16.1: a base that moved is merged into the claim branch first.
        if (plan.mergeBase) {
          sync(runner, branch);
          gitSync(runner.root, ["merge", "-q", "--no-edit", `origin/${base}`]);
          gitSync(runner.root, [
            "push",
            "-q",
            "origin",
            `HEAD:refs/heads/${branch}`,
          ]);
          plan = decide();
        }
        if (plan.action === "none") return { action: "none" };
        const interrupted = args.interrupt === "before-tick";
        // The tick rides with the work when the done branch is the base
        // (16.2). An interrupted runner never gets to it.
        if (
          plan.action !== "push-claim-branch" &&
          !interrupted &&
          plan.tick === "same-commit"
        )
          await tick(runner, branch, task);
        gitSync(runner.root, ["fetch", "-q", "origin"]);
        const candidate = world.head(branch);
        const result: StepResult = { action: plan.action };
        if (plan.action === "fast-forward-base") {
          result.landed = await guardedFastForward(runner.root, {
            url: world.origin,
            branch: base,
            base: world.head(base),
            candidate,
            env,
            claims: [branch],
          });
        } else if (plan.action === "push-claim-branch") {
          return result;
        } else {
          const { number } = await runner.github.createPullRequest(REPOSITORY, {
            head: branch,
            base,
            draft: plan.action === "open-draft-pull-request",
          });
          result.pull = number;
          if (plan.action === "open-and-merge-pull-request")
            result.landed = await headGuardedMerge(
              runner.github,
              REPOSITORY,
              number,
              candidate,
              "merge",
              {},
              { root: runner.root, branch },
            );
        }
        if (result.landed && !interrupted) {
          // A done branch other than the base gets its own tick commit.
          if (plan.tick === "own-commit") await tick(runner, done, task);
          if (plan.deleteClaimBranch) await finish(runner, task);
        }
        return result;
      },

      // `writes` counts what the step changed on GitHub: each branch made,
      // moved or deleted, and each pull request opened or merged.
      recover: async (runner, args) => {
        const before = githubState(),
          task = taskOfArgs(args),
          [spec, id] = taskParts(task),
          branch = claimBranch({ id, planId: spec }),
          { base, done } = await placeOf(task),
          leases = world.refs(`avoozl-lease/${spec}/${id}/`),
          first = leases.sort(
            (a, b) => generationOf(a.ref) - generationOf(b.ref),
          )[0],
          pull = world.pulls.find(
            (item) => item.head === branch && item.merged,
          ),
          head = world.has(branch) ? world.head(branch) : pull?.headSha,
          // The start commit the first lease recorded (15.1).
          start =
            first &&
            (parseLease(
              world.git(["log", "-1", "--format=%B", first.object.sha]),
            ).start ??
              first.object.sha),
          landed =
            start !== undefined &&
            head !== undefined &&
            landedWork({
              graph: world.graph(),
              start,
              head,
              baseHead: world.head(base),
              pull: pull ? { merged: true, head: pull.headSha } : null,
            }),
          plan = landingAction({
            mode: "direct",
            checks: true,
            landed,
            base,
            done,
          });
        if (!landed)
          return {
            action: "none",
            landed: false,
            writes: githubWrites(before, githubState()),
          };
        // Landed work whose tick is missing: tick it on the done branch in
        // its own commit, then delete its claim branch and leases (16.5).
        gitSync(runner.root, ["fetch", "-q", "origin"]);
        await tick(runner, found(plan.base), task);
        if (plan.deleteClaimBranch) await finish(runner, task);
        return {
          action: plan.action,
          landed: true,
          writes: githubWrites(before, githubState()),
        };
      },

      mergePr: async (runner, args) => {
        const [spec, id] = taskParts(taskOfArgs(args)),
          branch = claimBranch({ id, planId: spec }),
          pull = world.openPull(branch);
        if (!pull) throw new Error(`${args.task} has no open pull request`);
        const merged = await headGuardedMerge(
          runner.github,
          REPOSITORY,
          pull.number,
          world.head(branch),
          "merge",
        );
        return { merged };
      },

      // A blocked member with no commit shortens the run (23.10): Avoozl's
      // renewal keeps the first `keep` later members and drops the rest.
      shorten: async (runner, args) => {
        const task = taskOfArgs(args),
          [spec, id] = taskParts(task),
          kept = (runner.members[task] ?? []).slice(0, args.keep ?? 0);
        await refreshClaims(runner.store, runner.github);
        const lease = claimOf(runner.store, REPOSITORY, id)?.lease;
        await renewMembers(
          runner.store,
          runner.github,
          REPOSITORY,
          id,
          (lease?.members ?? []).filter((member) =>
            kept.includes(`${spec}/${member.id}`),
          ),
        );
        runner.members[task] = kept;
        return { members: kept };
      },

      deleteBranch: async (runner, args) => {
        const branch = args.branch ?? claimBranch(asTask(taskOfArgs(args)));
        return deleteClaim(runner.store, runner.github, {
          repository: REPOSITORY,
          branch,
        });
      },
    };

    for (const [index, step] of (testCase.steps ?? []).entries()) {
      const where = `step ${index + 1} (${step.runner} ${step.do})`,
        runner = runners.get(step.runner),
        { runner: _runner, do: action, expect, pause, ...args } = step;
      assert.ok(runner, `${where}: ${step.runner} is not one of the runners`);
      assert.ok(STEPS.includes(action), `${where}: ${action} is not a step`);
      runner.paused = false;
      // The commits GitHub makes in a step with `afterHours` carry its time.
      world.at = "afterHours" in args ? clock(args as StepArgs) : null;
      const result = await OPS[action](runner, args as StepArgs);
      for (const [key, want] of Object.entries(expect ?? {}))
        assert.deepEqual(result[key], want, `${where}: ${key}`);
      runner.paused = Boolean(pause);
    }
    for (const runner of runners.values())
      assert.ok(
        !runner.paused,
        `${runner.name} is paused and never acts again`,
      );

    return await probes(testCase, world, runners, {
      ready: () => ready(view(login), specsOf(treeOf())),
      treeOf,
    });
  } finally {
    world.close();
  }
}

const hasLocal = (root: string, branch: string) => {
  try {
    gitSync(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
};

const asTask = (task: string) => {
  const [planId, id] = taskParts(task);
  return { planId, id };
};

const isAncestor = (world: World, older: string, newer: string) => {
  try {
    world.git(["merge-base", "--is-ancestor", older, newer]);
    return true;
  } catch {
    return false;
  }
};

// The leaf tasks ticked in a spec tree, as `spec/task`, sorted.
function tickedTasks(tree: Record<string, string>) {
  const specs: Specs = specsOf(tree);
  return Object.entries(specs)
    .flatMap(([name, files]) => {
      const parsed = parseSpec({
          name,
          exists: true,
          files,
          linked: linkedOf(specs),
        }),
        done = new Set(
          parsed.items
            .filter((item) => item.mark === "x")
            .map((item) => item.id),
        );
      return parsed.proposals
        .filter((task) => task.kind === "leaf" && done.has(task.id))
        .map((task) => `${name}/${task.id}`);
    })
    .sort();
}

// The state the scenario ends in, for each probe its `then` lists.
async function probes(
  testCase: KitCase,
  world: World,
  runners: Map<string, Runner>,
  {
    ready: readyList,
    treeOf,
  }: { ready: () => Promise<string[]>; treeOf: () => Record<string, string> },
) {
  const out: Record<string, unknown> = {},
    want = Object.keys(testCase.then);
  const lease = (task: string) => {
    const [spec, id] = taskParts(task);
    return world
      .refs(`avoozl-lease/${spec}/${id}/`)
      .sort((a, b) => generationOf(a.ref) - generationOf(b.ref));
  };
  if (want.includes("leaseHolder"))
    out.leaseHolder = Object.fromEntries(
      Object.keys(testCase.then.leaseHolder ?? {}).map((task) => {
        const newest = lease(task).at(-1);
        return [
          task,
          newest
            ? world.creators.get(newest.ref.replace(/^refs\/heads\//, ""))
            : null,
        ];
      }),
    );
  if (want.includes("leases"))
    out.leases = Object.fromEntries(
      Object.keys(testCase.then.leases ?? {}).map((task) => [
        task,
        lease(task).map((item) => generationOf(item.ref)),
      ]),
    );
  // Rule 15.1: the newest lease commit's message, as any runner reads it.
  if (want.includes("lease"))
    out.lease = Object.fromEntries(
      Object.keys(testCase.then.lease ?? {}).map((task) => {
        const newest = lease(task).at(-1),
          lines = newest
            ? world
                .git(["log", "-1", "--format=%B", newest.object.sha])
                .split("\n")
            : [],
          blocks = lines.findIndex((line) => line.startsWith("Member: ")),
          first = blocks < 0 ? lines : lines.slice(0, blocks),
          values = (key: string, from = lines) =>
            from
              .filter((line) => line.startsWith(`${key}: `))
              .map((line) => line.slice(key.length + 2));
        return [
          task,
          newest
            ? {
                subject: lines[0],
                startsAtBase:
                  values("Start")[0] ===
                  world.head(testCase.runner.defaultBranch),
                task: values("Task")[0] ?? null,
                // The first member's lines end at the first `Member:` block.
                done: values("Done", first),
                ...(values("Member").length
                  ? { members: values("Member") }
                  : {}),
              }
            : null,
        ];
      }),
    );
  if (want.includes("claims"))
    out.claims = Object.fromEntries(
      [...runners.values()]
        .filter((runner) => runner.claimed !== undefined)
        .map((runner) => [runner.name, runner.claimed]),
    );
  if (want.includes("rejectedPushes"))
    out.rejectedPushes = [...runners.values()]
      .filter((runner) => runner.pushes.includes("rejected"))
      .map((runner) => runner.name)
      .sort();
  if (want.includes("branches"))
    out.branches = world
      .branches()
      .filter((name) => name.startsWith("avoozl/"))
      .sort();
  if (want.includes("pullRequests"))
    out.pullRequests = Object.fromEntries(
      world.pulls.map((pull) => [
        pull.head,
        {
          state: pull.merged ? "merged" : "open",
          mergedBy: pull.mergedBy ?? null,
          verified: pull.merged
            ? world.signed.has(found(pull.mergeCommit))
            : false,
        },
      ]),
    );
  if (want.includes("ticked")) out.ticked = tickedTasks(treeOf());
  if (want.includes("ready")) out.ready = await readyList();
  return out;
}
