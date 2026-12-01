// The holds of stalled-workers §D3 that keep a due timed wait asleep, in the
// order workerState checks them, for tests whose task `a` of plan `plan-1`
// (spec `parser`) waits. wake.test.ts and worker-state.test.ts share them.
import type { Operations } from "../api/operations.ts";
import type { Store } from "../store/store.ts";

export interface HoldContext {
  store: Store;
  ops: Operations;
  // The id of task `a`'s repository row.
  repository: string;
  // Turns Autopilot off the way this test runs the wake.
  autopilotOff: () => void;
}

// Task `a`'s repository on GitHub as `o/r1`, and its claim carrying `lease`.
export function claimWith(
  store: Store,
  repository: string,
  lease: Record<string, unknown>,
) {
  store.put("repositories", {
    ...store.get<Record<string, unknown>>("repositories", repository),
    id: repository,
    github: "o/r1",
  });
  store.setMeta("claims.branches", {
    "o/r1": [
      {
        spec: "plan-1",
        task: "a",
        branch: "avoozl/plan-1/a",
        sha: "c1",
        own: true,
        lease: {
          ref: "avoozl-lease/plan-1/a/1",
          generation: 1,
          sha: "c2",
          ...lease,
        },
      },
    ],
  });
}

export const WAIT_HOLDS: [
  string,
  (context: HoldContext) => unknown | Promise<unknown>,
][] = [
  [
    "the spec is stopped",
    ({ store }) =>
      store.setMeta("labels.specs", { "plan-1": { stopped: true } }),
  ],
  [
    "Stop the line",
    ({ ops }) => ops.execute("flow.stop", { full: true, reason: "red" }),
  ],
  ["Autopilot is off", ({ autopilotOff }) => autopilotOff()],
  [
    "the spec changed since the lease",
    ({ store, repository }) =>
      claimWith(store, repository, {
        task: "Task a",
        done: ["Works before the edit."],
      }),
  ],
  [
    "the spec is not approved",
    ({ store }) => {
      const data = structuredClone(store.read());
      for (const task of data.tasks) task.needsReview = true;
      store.commit(data, "Draft");
    },
  ],
  [
    // The spec's issue #7 is published; a tick with GitHub reads its
    // assignee again, and a test whose GitHub assigns it to someone else
    // keeps the same result.
    "the spec issue is assigned to someone else",
    ({ store, repository }) => {
      const plan = store.get<Record<string, unknown>>("plans", "plan-1");
      store.put("plans", { ...plan, id: "plan-1", state: "approved" });
      store.put("receipts", {
        id: "github-parent:plan:plan-1",
        repository,
        number: 7,
      });
      store.setMeta("assignee.specs", {
        parser: { pass: false, reason: "assigned to someone else" },
      });
    },
  ],
];
