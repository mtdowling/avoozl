// A workspace for early review tests and the workflow kit (pf-6.3 to pf-6.7):
// a bare origin and a checkout, a store with one running task in `pr`
// landing with early review on, its worktree on the claim branch, and helpers
// for the checkpoints and the done report that follow.
import fs from "node:fs";
import path from "node:path";
import { digest } from "../../model.ts";
import type { Checkpoint } from "../delivery/checkpoints.ts";
import { listCheckpoints } from "../delivery/checkpoints.ts";
import { Store } from "../store/store.ts";
import { git, leaf, originCheckout } from "./delivery-fixture.ts";
import { snapshot } from "./fixtures.ts";
import { temporaryDirectory } from "./temporary.ts";
import { found } from "./view-shapes.ts";

export function earlyWorld({
  task = "t1",
  spec = "s",
  branch = `avoozl/${task}`,
  title,
  acceptance = [`${task} works.`],
  repository = {},
}: {
  task?: string;
  spec?: string;
  branch?: string;
  title?: string;
  acceptance?: string[];
  repository?: Record<string, unknown>;
} = {}) {
  const root = temporaryDirectory("avoozl-early-"),
    { origin, checkout } = originCheckout(root),
    store = new Store(path.join(root, "workspace.sqlite")),
    wt = path.join(root, "wt", task);
  store.initialize({
    ...snapshot(),
    tasks: [
      leaf(task, { acceptance, planId: spec, ...(title ? { title } : {}) }),
    ],
    edges: [],
  });
  store.put("repositories", {
    id: "app",
    root: checkout,
    baseBranch: "main",
    landing: "pr",
    earlyReview: true,
    github: "acme/app",
    worktreeRoot: path.join(root, "wt"),
    ...repository,
  });
  store.put("plans", { id: spec, spec, hash: digest(`plan ${spec}`) });
  git(checkout, "worktree", "add", "-q", "-b", branch, wt, "main");
  store.put("task_worktrees", {
    id: task,
    taskId: task,
    path: wt,
    branch,
    repository: "app",
  });
  store.put("task_deliveries", {
    id: task,
    taskId: task,
    state: "running",
    attempts: [],
  });
  store.put("session_bindings", {
    id: `slot-${task}`,
    slot: `slot-${task}`,
    taskId: task,
    role: "worker",
    attempt: 1,
    status: "working",
  });
  let counter = 0;
  // A commit in the task's worktree.
  const commit = (file = `work-${++counter}.txt`, text = "work\n") => {
    fs.mkdirSync(path.dirname(path.join(wt, file)), { recursive: true });
    fs.writeFileSync(path.join(wt, file), text);
    git(wt, "add", ".");
    git(wt, "commit", "-qm", `Change ${file}`);
    return git(wt, "rev-parse", "HEAD");
  };
  return {
    root,
    origin,
    checkout,
    store,
    task,
    branch,
    wt,
    close: () => store.close(),
    commit,
    // A new commit and its checkpoint as `pending`.
    checkpoint({
      commit: given,
      ready = "The first part is ready.",
      underway = "The rest.",
      criteria = [1],
    }: Partial<
      Pick<Checkpoint, "commit" | "ready" | "underway" | "criteria">
    > = {}) {
      const at = given ?? commit(),
        number = (listCheckpoints(store, task).at(-1)?.number ?? 0) + 1;
      return store.put<Checkpoint>("task_checkpoints", {
        id: `${task}#${number}`,
        taskId: task,
        attempt: 1,
        number,
        commit: at,
        ready,
        underway,
        criteria,
        state: "pending",
        reason: null,
        at: "2026-11-25T10:00:00Z",
      });
    },
    // The worker reports done at a new commit that verification passed.
    done() {
      const head = commit("more.txt", "more\n");
      store.put("task_deliveries", {
        id: task,
        taskId: task,
        state: "verified",
        commit: head,
        attempts: [{ attempt: 1, outcome: "done", commit: head }],
        verifications: [],
      });
      store.put("session_bindings", {
        ...found(store.get<{ id: string }>("session_bindings", `slot-${task}`)),
        report: {
          kind: "done",
          text: "",
          commit: head,
          at: "2026-11-25T11:00:00Z",
        },
        source: "conductor",
        conductor: "cli",
        boundAt: "2026-11-25T09:00:00Z",
      });
      return head;
    },
  };
}
