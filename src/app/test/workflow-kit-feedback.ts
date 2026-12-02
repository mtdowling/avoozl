// The workflow kit's feedback probes (rule 21): a case's `feedback` is read
// through Avoozl's own routing, counting, delivery and answer code, over real
// git for the claim and lease commits (a bare origin) and a workspace cache in
// memory. `deliver` and `show` are the probes; workflow-kit/README.md
// documents the case field.
import { POSTED } from "../github/github-posted.ts";
import type { IssueFeedback, PullFeedback } from "../github/github.ts";
import { deliveryPolicy } from "../delivery/delivery.ts";
import { recordAnswers, scopeNeedsYou } from "../delivery/feedback-answers.ts";
import { planFeedbackRounds } from "../delivery/feedback-rounds.ts";
import {
  authorCounter,
  type FeedbackRoute,
  type FeedbackRow,
  type FeedbackSource,
  HIDDEN,
  itemKey,
  keepFeedback,
  NOT_COUNTED,
  recordDelivery,
} from "../delivery/feedback-routing.ts";
import type { Store } from "../store/store.ts";
import {
  cacheClaim,
  claimBranch,
  claimFirst,
  claimOf,
  leaseSigner,
  parseLease,
  refreshClaims,
  renewFeedback,
  resumeClaim,
} from "../workers/claims.ts";
import { statusComplete } from "../../model.ts";
import { found } from "./view-shapes.ts";
import { roleOf } from "./workflow-kit-github.ts";
import { gitSync, REPOSITORY, World } from "./workflow-kit-world.ts";

// One item as a case writes it (workflow-kit/README.md). `key` is `kind:id`.
export interface KitFeedbackItem {
  key: string;
  kind: "review" | "line" | "comment";
  author: string;
  authorType?: string;
  at: string;
  body: string;
  posted?: boolean;
  hidden?: boolean;
}
export interface KitFeedback {
  // Where the items are read: a pull request of `task`'s claim branch, a
  // labeled issue (the task is `issue-<number>`), or the spec issue of `spec`.
  source: {
    kind: "pull" | "issue";
    number: number;
    task?: string;
    labeled?: boolean;
    spec?: string;
  };
  items: KitFeedbackItem[];
  // The tasks with a claim, as `spec/task` or `issue-<n>`. A pull request
  // or labeled issue source claims its own task when this is missing.
  claims?: string[];
  // The `Feedback:` lines the claims' lease commits carry.
  lease?: string[];
  // False: another runner of the same login holds the newest lease.
  holder?: boolean;
  // True: the runner takes the next lease on the claim, which copies the
  // `Feedback:` lines (15.7).
  handoff?: boolean;
  // True: every claimed task is done (18.1).
  done?: boolean;
  bots?: string[];
  // How many times the runner reads and delivers (default 1).
  ticks?: number;
  // The worker's answers to what it was sent, for the first claim.
  answers?: {
    item: string;
    answer: string;
    note?: string;
    suggestion?: string;
  }[];
}
export interface FeedbackCase {
  runner: { login: string };
  writers?: string[];
  readers?: string[];
  approvers?: string[];
  feedback?: KitFeedback;
}
interface KitTask {
  id: string;
  planId: string;
  title?: string;
  acceptance?: string[];
  [key: string]: unknown;
}

const POLICY = deliveryPolicy({ lanes: { local: 2 }, delivery: {} });

// The written parts of one item, as GitHub's reader returns them.
const written = (item: KitFeedbackItem) => ({
  id: item.key.slice(item.key.indexOf(":") + 1),
  body: item.posted ? `${item.body}\n\n${POSTED}` : item.body,
  url: `https://github.com/${REPOSITORY}/pull/1#${item.key}`,
  login: item.author,
  authorType: item.authorType ?? "User",
  editedAt: null,
  minimized: Boolean(item.hidden),
  commit: null,
  at: item.at,
});

function pullRead(number: number, items: KitFeedbackItem[]): PullFeedback {
  return {
    number,
    url: "u",
    updatedAt: "2026-11-25T11:00:00Z",
    head: "c1",
    base: "main",
    mergeable: "MERGEABLE",
    autoMerge: false,
    mergeState: null,
    reviewDecision: null,
    baseHead: null,
    checks: [],
    reviews: items
      .filter((item) => item.kind === "review")
      .map((item) => ({ ...written(item), state: "COMMENTED" })),
    threads: items
      .filter((item) => item.kind === "line")
      .map((item) => ({
        id: `thread-${item.key}`,
        resolved: false,
        outdated: false,
        path: "src/parse.ts",
        line: 88,
        originalLine: 88,
        comments: [written(item)],
      })),
    comments: items
      .filter((item) => item.kind === "comment")
      .map((item) => written(item)),
  };
}

const issueRead = (
  number: number,
  items: KitFeedbackItem[],
): IssueFeedback => ({
  number,
  updatedAt: "2026-11-25T11:00:00Z",
  comments: items.map(written),
});

// The names of a task in a case: `spec/task`, or `issue-<n>`.
const nameOf = (task: Pick<KitTask, "id" | "planId">) =>
  task.id.startsWith("issue-") ? task.id : `${task.planId}/${task.id}`;

// Runs the case's feedback and answers `deliver`, each task's delivered
// keys in the order they were sent, and `show`, each key Avoozl shows and
// does not deliver, with why. `scope` holds the Needs you rows the worker's
// answers raised and whether the spec text changed.
export async function feedbackProbes(
  testCase: FeedbackCase,
  { tasks, makeStore }: { tasks: KitTask[]; makeStore: () => Promise<Store> },
) {
  const feedback = found(testCase.feedback, "feedback"),
    { source } = feedback,
    labeledTask = `issue-${source.number}`,
    claims = feedback.claims ?? [
      source.labeled ? labeledTask : found(source.task, "feedback.source.task"),
    ],
    all: KitTask[] = [
      ...tasks,
      ...(source.labeled || claims.includes(labeledTask)
        ? [{ id: labeledTask, planId: labeledTask, title: labeledTask }]
        : []),
    ],
    claimed = claims.map((name) =>
      found(
        all.find((task) => nameOf(task) === name),
        name,
      ),
    ),
    world = new World({ files: { "README.md": "# Test\n" } });
  const runner = async (name: string) => {
    const checkout = world.clone(name),
      store = await makeStore();
    gitSync(checkout, ["config", "user.name", "Test"]);
    gitSync(checkout, ["config", "user.email", "test@example.com"]);
    const data = store.read(),
      [sample] = data.tasks;
    data.tasks = all.map((task) => ({
      ...sample,
      ...task,
      repository: "widget",
      status: feedback.done ? "accepted" : "planned",
    })) as typeof data.tasks;
    store.write(data);
    store.put("repositories", {
      id: "widget",
      root: checkout,
      github: REPOSITORY,
    });
    return { checkout, store, github: world.github(name) };
  };
  try {
    const a = await runner("a");
    for (const task of claimed)
      await claimFirst(
        a.github,
        [{ task, repository: { github: REPOSITORY, root: a.checkout } }],
        { baseOf: () => "main" },
      );
    await refreshClaims(a.store, a.github);
    const marks = parseLease(
      [
        "Lease",
        "",
        ...(feedback.lease ?? []).map((line) => `Feedback: ${line}`),
      ].join("\n"),
    ).feedback;
    if (marks?.length)
      for (const task of claimed)
        await renewFeedback(
          a.store,
          a.github,
          REPOSITORY,
          task.id,
          () => marks,
        );
    let run = a;
    if (feedback.handoff || feedback.holder === false) {
      run = await runner("b");
      await refreshClaims(run.store, run.github);
      if (feedback.handoff)
        for (const task of claimed) {
          const claim = found(claimOf(run.store, REPOSITORY, task.id)),
            resumed = found(
              await resumeClaim(run.github, {
                repository: REPOSITORY,
                claim,
                task,
                signer: await leaseSigner(run.checkout),
              }),
              `lease on ${task.id}`,
            );
          cacheClaim(run.store, REPOSITORY, {
            ...claim,
            sha: resumed.head,
            own: true,
            lease: resumed.lease,
          });
        }
    }
    for (const task of claimed)
      run.store.put("session_bindings", {
        id: `chat-${task.id}`,
        slot: `chat-${task.id}`,
        taskId: task.id,
        role: "worker",
        attempt: 1,
        title: `avoozl:${task.id}`,
        source: "tick",
        executor: "kirocrew",
        boundAt: "2026-11-24T10:00:00.000Z",
        status: "idle",
      });
    const count = authorCounter({
        permission: async (login) => roleOf(testCase, login),
        approver: async (login) => Boolean(testCase.approvers?.includes(login)),
        bots: feedback.bots,
      }),
      read: FeedbackSource = { kind: source.kind, number: source.number },
      route: FeedbackRoute = source.labeled
        ? { kind: "labeled" }
        : source.kind === "pull"
          ? {
              kind: "pull",
              branch: claimBranch(
                found(
                  all.find((task) => nameOf(task) === source.task),
                  `${source.task}`,
                ),
              ),
            }
          : { kind: "spec", spec: found(source.spec, "feedback.source.spec") },
      plans = () =>
        JSON.stringify(run.store.list("plans").map((plan) => plan.files)),
      before = plans(),
      deliver: Record<string, string[]> = {};
    for (let tick = 0; tick < (feedback.ticks ?? 1); tick++) {
      await keepFeedback(
        run.store,
        REPOSITORY,
        read,
        source.kind === "pull"
          ? pullRead(source.number, feedback.items)
          : issueRead(source.number, feedback.items),
        count,
        route,
      );
      for (const round of planFeedbackRounds(run.store, POLICY).rounds) {
        const task = found(all.find((item) => item.id === round.taskId));
        (deliver[nameOf(task)] ??= []).push(...round.sent.map(itemKey).sort());
        await recordDelivery(
          run.store,
          run.github,
          REPOSITORY,
          round.taskId,
          round.sent,
        );
      }
    }
    if (feedback.answers)
      recordAnswers(
        run.store,
        claimed[0].id,
        feedback.answers as Parameters<typeof recordAnswers>[2],
        "2026-11-25T12:00:00Z",
      );
    const shown = new Map<string, string>();
    for (const row of run.store.list<FeedbackRow>("pr_feedback")) {
      const why =
        row.state === "shown"
          ? row.reason === HIDDEN
            ? "hidden"
            : row.reason === NOT_COUNTED
              ? "not-counted"
              : row.reason
          : row.state === "after-done" || row.state === "spec"
            ? row.state
            : null;
      if (why) shown.set(itemKey(row), String(why));
    }
    const data = run.store.read();
    return {
      deliver,
      done: claimed
        .filter((task) =>
          statusComplete(
            data,
            data.tasks.find((item) => item.id === task.id)?.status,
          ),
        )
        .map(nameOf),
      show: [...shown].sort().map(([key, why]) => ({ key, why })),
      ...(feedback.answers
        ? {
            scope: {
              decisions: scopeNeedsYou(run.store).length,
              specChanged: plans() !== before,
            },
          }
        : {}),
    };
  } finally {
    world.close();
  }
}
